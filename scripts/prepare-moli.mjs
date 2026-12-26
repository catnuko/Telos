import { resolve } from 'node:path'
import { prepareMoli } from './moli-runtime.mjs'

const arch = process.platform === 'win32' ? 'x64' : process.arch
prepareMoli(process.platform + '-' + arch, resolve('.moli-runtime'))
