import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, link, mkdtemp, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { format } from 'date-fns'
import { I18nT } from '@lang/runtime'

const execFileAsync = promisify(execFile)

export async function dumpDatabases(
  bin: string,
  options: string[],
  password: string,
  databases: string[],
  saveDir: string
): Promise<string[]> {
  const errors: string[] = []
  const time = format(new Date(), 'yyyy-MM-dd-HH-mm-ss-SSS')
  const staging = await mkdtemp(join(saveDir, '.flyenv-backup-'))
  const batch = basename(staging).slice(-6)
  const env = { ...process.env, MYSQL_PWD: password }

  try {
    for (const [index, database] of databases.entries()) {
      const partial = join(staging, `${index}.sql`)
      try {
        if (!database || /[/\\]/.test(database)) throw new Error('Invalid database name')
        await execFileAsync(bin, [...options, `--result-file=${partial}`, '--', database], {
          env,
          windowsHide: true,
          shell: false
        })
        const target = join(saveDir, `${database}-backup-${time}-${batch}-${index}.sql`)
        // Link publishes the completed file atomically without replacing an existing dump.
        // Removable media may lack hard links; copying must also be exclusive.
        try {
          await link(partial, target)
        } catch (error) {
          if (
            !['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(
              (error as NodeJS.ErrnoException).code ?? ''
            )
          )
            throw error
          await copyFile(partial, target, constants.COPYFILE_EXCL)
        }
      } catch {
        errors.push(I18nT('mysql.backupFail', { database, error: `${basename(bin)} failed` }))
      }
    }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch((err: NodeJS.ErrnoException) =>
      console.warn('Database backup staging cleanup failed', err.code)
    )
  }
  return errors
}
