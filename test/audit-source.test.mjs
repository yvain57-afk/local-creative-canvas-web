import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectSource } from '../scripts/audit-source.mjs'

test('source scan redacts probable credentials and allows explicit fixture values',()=>{
  const candidate='sk-proj-'+Array.from({length:40},()=>String.fromCharCode(97+Math.floor(Math.random()*26))).join('')
  const result=inspectSource('secret='+candidate)
  assert.equal(result.length,1)
  assert.equal(result[0].kind,'OpenAI credential')
  assert.ok(!JSON.stringify(result).includes(candidate))
  assert.deepEqual(inspectSource('sk-test-only-not-a-real-secret-123456'),[])
})
