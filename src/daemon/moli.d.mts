import type { Connection } from './ego/transport.mjs'
export function connectMoli(home: string): Connection
export function moliRunning(): boolean
export function moliPath(): string | undefined
export function testMoli(home: string): Promise<void>
