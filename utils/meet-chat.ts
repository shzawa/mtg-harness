const sendLabel =
  /^(?:Send(?: a message)?(?: to everyone)?|(?:全員に)?(?:メッセージを)?送信)(?:$|[\s（(])/i;
const messageLabel =
  /^(?:(?:Send|Enter|Type|Write) a message|Message(?: everyone)?|(?:全員に)?メッセージ(?:を(?:送信|入力))?)(?:$|[\s…（(])/i;

export function visible(element: HTMLElement): boolean {
  return (
    element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
    element.getBoundingClientRect().width > 0
  );
}
function label(element: HTMLElement): string {
  return (
    element.getAttribute('aria-label') ||
    element.getAttribute('data-tooltip') ||
    element.title ||
    element.innerText ||
    ''
  ).trim();
}
export function control(pattern: RegExp, root: ParentNode = document): HTMLElement | undefined {
  return Array.from(root.querySelectorAll<HTMLElement>('button,[role="button"]')).find(
    (element) => pattern.test(label(element)) && visible(element),
  );
}
export function joined(): boolean {
  return !!control(/^(?:通話から退出|通話を終了|Leave call|End call)(?:$|[\s（(])/i);
}
export function accountEmail(): string | undefined {
  const addresses = (text: string) => [
    ...new Set(text.toLowerCase().match(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/g)),
  ];
  for (const element of document.querySelectorAll<HTMLElement>(
    '[aria-label^="Google Account" i],[aria-label^="Google アカウント"],[data-self-name][data-email]',
  )) {
    if (!visible(element)) continue;
    const emails = addresses(element.dataset.email || label(element));
    if (emails.length === 1) return emails[0];
  }
  // Meet's pre-join account switcher displays the address next to its link.
  for (const link of document.querySelectorAll<HTMLElement>('a,button,[role="button"]')) {
    if (
      !/^(?:Switch accounts?|アカウント[をの]切り替え(?:る)?)$/i.test(label(link)) ||
      !visible(link)
    )
      continue;
    let parent = link.parentElement;
    for (
      let i = 0;
      i < 3 && parent && parent !== document.body;
      i++, parent = parent.parentElement
    ) {
      // Adjacent inline elements can render as "user@example.comSwitch account".
      // Read the address separately from the switcher's own label.
      const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT);
      const emails = new Set<string>();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (link.contains(node) || !node.parentElement || !visible(node.parentElement)) continue;
        for (const address of addresses(node.textContent ?? '')) emails.add(address);
      }
      if (emails.size) return emails.size === 1 ? [...emails][0] : undefined;
    }
  }
}

export const chatToggleLabel =
  /^(?:全員とチャット|参加者全員とチャット|Chat with everyone|Chat with all)(?:$|[\s（(])/i;

export function openChat(): void {
  const toggle = control(chatToggleLabel);
  if (toggle) {
    if (
      toggle.getAttribute('aria-pressed') !== 'true' &&
      toggle.getAttribute('aria-expanded') !== 'true' &&
      !toggle.matches(':disabled,[aria-disabled="true"]')
    )
      toggle.click();
    return;
  }
  togglePanelShortcut('c');
}

// Meet can remove the toolbar buttons in narrow windows.
export function togglePanelShortcut(key: 'p' | 'c'): void {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const upper = key.toUpperCase();
  const options = {
    key,
    code: 'Key' + upper,
    keyCode: upper.charCodeAt(0),
    which: upper.charCodeAt(0),
    ctrlKey: true,
    metaKey: mac,
    altKey: !mac,
    bubbles: true,
    cancelable: true,
    composed: true,
  };
  for (const type of ['keydown', 'keyup'])
    document.body.dispatchEvent(new KeyboardEvent(type, options));
}

type Editor = HTMLTextAreaElement | HTMLElement;
function editor(embedded: boolean): Editor | undefined {
  const inputs = [
    ...document.querySelectorAll<HTMLElement>(
      'textarea,[contenteditable="true"],[contenteditable="plaintext-only"]',
    ),
  ].filter(
    (element) =>
      visible(element) &&
      !element.matches(':disabled,[readonly],[aria-disabled="true"],[aria-readonly="true"]'),
  );
  const named = inputs.filter((element) =>
    ['aria-label', 'placeholder', 'data-placeholder', 'aria-placeholder'].some((name) =>
      messageLabel.test((element.getAttribute(name) || '').trim()),
    ),
  );
  if (named.length === 1) return named[0];
  // The embedded Google Chat composer can be labelled with the conversation title.
  if (embedded && inputs.length === 1 && inputs[0]?.getAttribute('role') === 'textbox')
    return inputs[0];
}
function contents(input: Editor): string {
  return input instanceof HTMLTextAreaElement
    ? input.value
    : input.innerText.replace(/\r\n/g, '\n');
}
function hasDraft(input: Editor): boolean {
  return input instanceof HTMLTextAreaElement
    ? input.value !== ''
    : !!input.textContent || !!input.querySelector('img,a,[contenteditable="false"]');
}
function setContents(input: Editor, text: string) {
  if (input instanceof HTMLTextAreaElement) input.value = text;
  else input.innerText = text;
  input.dispatchEvent(
    new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }),
  );
}
function sendButton(input: Editor): HTMLElement | undefined {
  for (
    let parent = input.parentElement;
    parent && parent !== document.body;
    parent = parent.parentElement
  ) {
    const button = control(sendLabel, parent);
    if (button) return button.matches(':disabled,[aria-disabled="true"]') ? undefined : button;
    if (parent.matches('form,[role="complementary"],[role="dialog"]')) break;
  }
}
export type ChatAction = 'probe' | 'prepare' | 'send' | 'clear';
export type ChatCommand = (action: ChatAction, text?: string) => Promise<boolean | number>;
export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function chatComposer(embedded: boolean): ChatCommand {
  let prepared: { input: Editor; text: string } | undefined;
  return async (action, text = '') => {
    const input = editor(embedded);
    if (action === 'probe') {
      if (!input) return false;
      // Negative means a user draft: the caller must leave it untouched.
      if (hasDraft(input)) return -1;
      return input instanceof HTMLTextAreaElement && input.maxLength > 0 ? input.maxLength : 0;
    }
    if (action === 'prepare') {
      if (!input || !text || hasDraft(input)) return false;
      prepared = { input, text };
      setContents(input, text);
      for (let i = 0; i < 30; i++) {
        if (!input.isConnected || contents(input) !== text) return false;
        if (sendButton(input)) return true;
        await pause(50);
      }
      return false;
    }
    if (!prepared || prepared.text !== text) return false;
    const ownDraft = prepared.input;
    prepared = undefined;
    if (!ownDraft.isConnected || contents(ownDraft) !== text) return false;
    if (action === 'clear') {
      setContents(ownDraft, '');
      return true;
    }
    const button = input === ownDraft && sendButton(input);
    if (!button) {
      setContents(ownDraft, '');
      return false;
    }
    button.click();
    return true;
  };
}

// Parse into an inert template: markup is never inserted into the Meet document.
export function chatText(description: string): string {
  const template = document.createElement('template');
  template.innerHTML = description;
  const read = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (!(node instanceof Element) || node.matches('script,style,template')) return '';
    if (node.localName === 'br') return '\n';
    const text = Array.from(node.childNodes, read).join('');
    if (node.localName === 'a') {
      const href = node.getAttribute('href') ?? '';
      if (/^https?:\/\//i.test(href) && href !== text.trim())
        return text.trim() ? `${text} (${href})` : href;
    }
    if (node.matches('li')) return `\n• ${text}\n`;
    if (node.matches('div,p,ul,ol,h1,h2,h3,blockquote')) return `\n${text}\n`;
    return text;
  };
  return Array.from(template.content.childNodes, read)
    .join('')
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
