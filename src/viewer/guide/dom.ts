export function el<K extends keyof HTMLElementTagNameMap>(tag: K, name = '', text = '') {
  const node = document.createElement(tag)
  if (name) node.className = name
  if (text) node.textContent = text
  return node
}
export function button(text: string, action: () => void) {
  const b = el('button', '', text)
  b.type = 'button'
  b.onclick = action
  return b
}
export function labelled(what: string, input: HTMLInputElement) {
  const label = el('label')
  label.append(input, what)
  return label
}
