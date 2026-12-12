import { cp, mkdir, rm, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = path.join(root, 'dist')
const target = path.join(root, 'android/app/src/main/assets/public')
await stat(path.join(source, 'index.html'))
// Only this generated directory, resolved inside this project, may be cleared.
const relative = path.relative(root, path.resolve(target))
if (relative.startsWith('..') || path.isAbsolute(relative) || relative !== path.join('android', 'app', 'src', 'main', 'assets', 'public')) throw new Error('Unsafe generated assets path')
await rm(target, { recursive: true, force: true })
await mkdir(target, { recursive: true })
await cp(source, target, { recursive: true })
console.log('Web assets copied to the Android app.')
