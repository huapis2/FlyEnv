import type { Connection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

export async function configureAccountSession(connection: Connection) {
  // mysql2 query placeholders escape string values with backslashes.
  // Match that behavior on this dedicated connection and preserve the other SQL modes.
  await connection.query(`
    SET SESSION sql_mode = TRIM(BOTH ',' FROM REPLACE(
      CONCAT(',', @@SESSION.sql_mode, ','), ',NO_BACKSLASH_ESCAPES,', ','
    ))
  `)
}

// Keep grant reload and all account updates on one maintenance connection. A
// second client may no longer be admitted once the grants have been reloaded.
export async function resetLocalPassword(
  open: () => Promise<Connection>,
  stop: () => PromiseLike<unknown>,
  user: string,
  password: string,
  mode: 'legacy' | 'native' | 'sha2'
) {
  let connection: Connection | undefined
  let failure = ''
  const changed: string[] = []
  const failed: string[] = []
  try {
    connection = await open()
    await configureAccountSession(connection)
    await connection.query('FLUSH PRIVILEGES')
    const [rows] = await connection.query<RowDataPacket[]>(
      `SELECT Host FROM mysql.user WHERE User = ? AND Host IN ('localhost', '127.0.0.1')`,
      [user]
    )
    const hosts = ['localhost', '127.0.0.1'].filter((host) => rows.some((row) => row.Host === host))
    if (!hosts.length) failure = 'No matching local database account'
    for (const host of hosts) {
      try {
        if (mode === 'legacy') {
          const [result] = await connection.query<ResultSetHeader>(
            'UPDATE mysql.user SET Password=PASSWORD(?) WHERE User=? AND Host=?',
            [password, user, host]
          )
          if (!result.affectedRows) throw new Error('Missing account')
        } else {
          const sql =
            mode === 'sha2'
              ? 'ALTER USER ?@? IDENTIFIED WITH caching_sha2_password BY ?'
              : 'ALTER USER ?@? IDENTIFIED BY ?'
          await connection.query(sql, [user, host, password])
        }
        changed.push(host)
      } catch {
        // Driver errors may contain the entire statement. Keep only the target.
        failed.push(host)
      }
    }
    if (mode === 'legacy' && changed.length) await connection.query('FLUSH PRIVILEGES')
    if (failed.length) {
      failure = `Password update failed: ${failed.join(', ')}`
      if (changed.length) failure += `; updated: ${changed.join(', ')}`
    }
  } catch {
    failure = 'Database password update could not be confirmed'
  } finally {
    try {
      await connection?.end()
    } catch {
      // The server stop below is required even if the client disconnects.
    }
    try {
      await stop()
    } catch {
      failure = `${failure || 'Password updated'}; maintenance service failed to stop`
    }
  }
  if (failure) throw new Error(failure)
}
