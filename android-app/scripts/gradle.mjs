import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const cwd = fileURLToPath(new URL('../android/', import.meta.url))
const windows = process.platform === 'win32'
const child = spawn(windows ? 'cmd.exe' : 'sh', windows ? ['/d', '/c', 'gradlew.bat', ...process.argv.slice(2)] : ['./gradlew', ...process.argv.slice(2)], { cwd, stdio: 'inherit' })
child.on('error', error => { console.error(error.message); process.exitCode = 1 })
child.on('exit', code => { process.exitCode = code ?? 1 })
