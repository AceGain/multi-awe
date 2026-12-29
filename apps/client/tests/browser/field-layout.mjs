import assert from 'node:assert/strict'

export async function assertNoFrame(row) {
  await row.waitFor()
  assert.equal(await row.evaluate(el => {
    for (let node = el; node && node.id !== 'main-content'; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (parseFloat(style.borderLeftWidth) && parseFloat(style.borderRightWidth)) return true
    }
    return false
  }), false, row.toString())
}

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

export async function assertProxyLayout(scope) {
  // Sequential measurements can span different frames of the dialog entrance animation.
  await scope.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  const controls = scope.getByRole('radiogroup', { name: '代理模式' })
    .or(scope.getByRole('button', { name: '检查代理' }))
    .or(scope.getByText('IP 地址', { exact: true }))
    .or(scope.getByLabel('IP 地址', { exact: true }))
    .or(scope.getByText('端口', { exact: true }))
    .or(scope.getByLabel('端口', { exact: true }))
  const boxes = await controls.evaluateAll(elements => elements.map(el => el.getBoundingClientRect().toJSON()))
  assert.equal(boxes.length, 6)
  const [modes, check, ipLabel, ip, portLabel, port] = boxes
  const center = box => box.y + box.height / 2
  assert.ok(modes.x + modes.width < check.x && Math.abs(center(modes) - center(check)) <= 1,
    JSON.stringify({ modes, check }))
  assert.ok(ip.y >= modes.y + modes.height && ip.width > port.width)
  assert.ok(ipLabel.x + ipLabel.width <= ip.x && ip.x + ip.width <= portLabel.x && portLabel.x + portLabel.width <= port.x)
  assert.ok([ipLabel, portLabel, port].every(box => Math.abs(center(box) - center(ip)) <= 1))
}
