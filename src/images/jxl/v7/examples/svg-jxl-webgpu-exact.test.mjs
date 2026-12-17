import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))

test('svg-jxl forwards webgpu option on exact still encode fallback', async () => {
  const src = fs.readFileSync(path.join(dir, 'svg-jxl.js'), 'utf8')
  const exactCalls = [...src.matchAll(/\.encode\([^\n]*fidelity:\s*'exact'[^\n]*\)/g)].map((m) => m[0])
  assert.ok(exactCalls.length >= 1, 'expected exact fallback encode call in svg-jxl.js')
  for (const call of exactCalls) {
    assert.equal(call.includes('...gpu'), true, `exact encode call dropped gpu option: ${call}`)
  }
})
