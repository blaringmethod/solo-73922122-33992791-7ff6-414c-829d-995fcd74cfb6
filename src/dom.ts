/** 极简 DOM 构造辅助 */

export function el<T extends HTMLElement = HTMLElement>(
  tag: string,
  className?: string,
  text?: string,
): T {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node as T;
}

export function numberInput(value: number | string, step = '1', min?: number): HTMLInputElement {
  const input = el<HTMLInputElement>('input', 'num-input');
  input.type = 'number';
  input.step = step;
  if (min !== undefined) input.min = String(min);
  input.value = String(value);
  input.inputMode = 'decimal';
  return input;
}

/** 仅当输入框未聚焦时回写值，避免打断用户键入 */
export function syncInput(input: HTMLInputElement, value: string | number): void {
  if (document.activeElement !== input) input.value = String(value);
}

export function iconButton(label: string, title: string, cls = 'icon-btn'): HTMLButtonElement {
  const btn = el<HTMLButtonElement>('button', cls, label);
  btn.type = 'button';
  btn.title = title;
  btn.setAttribute('aria-label', title);
  return btn;
}
