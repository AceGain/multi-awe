import assert from 'node:assert/strict'

export async function assertFieldLayout(scope, id, browseLabel) {
  const input = scope.locator('#' + id)
  const box = await input.boundingBox()
  assert.ok(box, id)
  if (browseLabel) {
    const button = await scope.getByRole('button', { name: browseLabel, exact: true }).boundingBox()
    assert.ok(button && button.x >= box.x + box.width, id + ' browse button should follow the input')
    const center = rect => rect.y + rect.height / 2
    assert.ok(Math.abs(center(box) - center(button)) <= 1, id + ' browse button should be vertically centered')
  }
  const descriptions = await input.evaluate(element =>
    element.ariaDescribedByElements.map(node => ({ id: node.id, top: node.getBoundingClientRect().top })))
  if (await scope.locator('#' + id + '-help').count()) {
    assert.ok(descriptions.some(item => item.id === id + '-help'), id + ' should reference its hint')
  }
  for (const item of descriptions) {
    assert.ok(item.top >= box.y + box.height, id + ' hint or error should be below the input')
  }
}
