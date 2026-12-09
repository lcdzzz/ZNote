import { existsSync, mkdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = fileURLToPath(new URL('..', import.meta.url))
const temporaryDirectory = resolve(project, '.tooling/tmp')
mkdirSync(temporaryDirectory, { recursive: true })
const env = { ...process.env, TMPDIR: temporaryDirectory }
const localCargo = resolve(project, '.tooling/cargo')
if (existsSync(resolve(localCargo, 'bin/cargo'))) {
  env.CARGO_HOME = localCargo
  env.RUSTUP_HOME = resolve(project, '.tooling/rustup')
  env.PATH = `${resolve(localCargo, 'bin')}:${env.PATH ?? ''}`
}

const [action, ...options] = process.argv.slice(2)
const child = action === 'test'
  ? spawn('cargo', ['test', '--manifest-path', 'src-tauri/Cargo.toml', ...options], { cwd: project, env, stdio: 'inherit' })
  : spawn(resolve(project, 'node_modules/.bin/tauri'), [action, ...options], { cwd: project, env, stdio: 'inherit' })

child.on('error', error => {
  console.error(error.message)
  process.exitCode = 1
})
child.on('exit', code => { process.exitCode = code ?? 1 })
