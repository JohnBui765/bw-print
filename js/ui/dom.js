// js/ui/dom.js
//
// One helper for building HTML elements in code:
//   el('button', { class: 'button', onclick: save }, 'Save')
// Attributes starting with "on" become event listeners; `hidden`, `disabled`
// and other true/false values set or remove the attribute; children can be
// strings, elements, or null (skipped).

export function el(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('on') && typeof value === 'function') {
      element.addEventListener(name.slice(2), value);
    } else if (value === true) {
      element.setAttribute(name, '');
    } else if (value !== false && value !== null && value !== undefined) {
      element.setAttribute(name, String(value));
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child instanceof Node ? child : String(child));
  }
  return element;
}
