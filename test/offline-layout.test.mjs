import test from 'node:test'
import assert from 'node:assert/strict'
import { render } from '../examples/layout/build.mjs'
import vm from 'node:vm'
const html = render()
const code = html.split('<script>')[1].split('</script>')[0]
for (let pin of [null, 1, 2, 4, 6, 10])
  test('offline poster grid, note at ' + pin, () => {
    const nodes = {}
    const context = vm.createContext({
      document: {
        documentElement: {},
        getElementById(id) {
          return (nodes[id] ??= { setAttribute() {} })
        },
      },
    })
    vm.runInContext(code, context)
    nodes.lang.onclick()
    assert.equal(nodes.one.textContent, 'Add next poster')
    assert.equal(vm.runInContext('items.length', context), 2)
    nodes.reset.onclick()
    if (pin) {
      for (let i = 0; i < pin; i++) nodes.one.onclick()
      nodes.pin.onclick()
    }
    nodes.all.onclick()
    const result = vm.runInContext('items', context)
    assert.equal(result.length, pin ? 12 : 11)
    assert.equal(
      new Set(result.filter((o) => o.i !== -1).map((o) => o.y)).size,
      2,
    )
    for (const a of result) {
      assert.ok(a.x >= 0 && a.x + a.width <= 968 && a.y + a.height <= 382)
      for (const b of result)
        if (a !== b)
          assert.ok(
            a.x + a.width <= b.x ||
              b.x + b.width <= a.x ||
              a.y + a.height <= b.y ||
              b.y + b.height <= a.y,
          )
    }
    assert.equal(nodes.one.disabled, true)
    if (pin) assert.match(nodes.board.innerHTML, /Cover/)
    assert.match(nodes.msg.textContent, /Both series complete/)
    assert.match(html, /MIT License/)
    assert.doesNotMatch(html, /@@credits@@|<script src=/)

    nodes.reset.onclick()
    assert.equal(nodes.board.innerHTML, '')
  })
