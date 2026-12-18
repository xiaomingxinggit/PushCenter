import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCatalog, type PushModule } from '../src/center/catalog.ts'

function sample(id: string): PushModule {
  return {
    id, name: id, Workspace: () => null,
    templates: [{ id: 'daily', name: '日报', useDraft: day => ({ status: 'empty', message: day }) }],
  }
}

test('不同业务可以提供自己的日报，导航和模板选择互不覆盖', () => {
  const first = sample('sales')
  const second = sample('stock')
  const catalog = createCatalog([first, second])
  assert.deepEqual(catalog.templates.map(t => t.key), ['sales/daily', 'stock/daily'])
  assert.equal(catalog.active('#/modules/stock'), second)
  assert.equal(catalog.active('#/modules/stock/extra'), undefined)
  assert.equal(catalog.active('#/'), undefined)
  assert.equal(catalog.templates[0].module, first)
  assert.equal(catalog.templates[1].template, second.templates[0])
  assert.deepEqual(createCatalog([]).templates, [])
})

test('重复标识和会改变路径的标识不会覆盖已注册内容', () => {
  const first = sample('sales')
  assert.throws(() => createCatalog([first, first]), /重复/)
  assert.throws(() => createCatalog([{ ...first, templates: [...first.templates, ...first.templates] }]), /重复/)
  assert.throws(() => createCatalog([sample('one/two')]), /标识/)
})
