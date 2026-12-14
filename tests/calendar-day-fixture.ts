export const roomName = '設計定例';
export const roomUrl = 'https://meet.google.com/abc-defg-hij';
export const hostEmail = 'host@example.test';
export const agendaHtml =
  '議題 &lt;A&gt;<br>資料：<a href="https://www.google.com/url?q=https%3A%2F%2Fexample.test%2Fdoc&amp;sa=D">メモ</a>';
export const expectedPost = '議題 <A>\n資料：メモ (https://example.test/doc)';

export interface DayEvent {
  id: string;
  title: string;
  link: string;
  description: string;
  start?: number;
  end?: number;
  allDay?: boolean;
  popupQuery?: boolean;
  ignoreFirstClick?: boolean;
  when?: string;
}
export function dayEvent(overrides: Partial<DayEvent> = {}): DayEvent {
  return {
    id: 'occurrence-one',
    title: roomName,
    link: roomUrl,
    description: agendaHtml,
    ...overrides,
  };
}

// The day chips and detail fields follow Calendar's rendered timed/all-day markup.
// Only the sample data is supplied by this fixture. The built extension owns the tab and the clicks.
export function dayPage(events: DayEvent[], email: string, delay: number): string {
  const serialized = JSON.stringify(events).replace(/</g, '\\u003c');
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><title>Google カレンダー</title>
  <header><button aria-label="Google アカウント: テスト (${email})">アカウント</button></header>
  <main><span>GMT+09</span><div id="grid"></div></main>
  <script>
    window.fixtureDayLoaded();
    function node(tag, attrs, text) {
      const el = document.createElement(tag);
      for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
      if (text !== undefined) el.textContent = text;
      return el;
    }
    for (const ev of ${serialized}) {
      const chip = node('div', {'data-eventchip':'','data-eventid':ev.id,'data-opens-details':''});
      const button = ev.allDay ? node('div',{'role':'button','data-stacked-layout-chip':''}) : chip;
      button.setAttribute('role','button'); if (button !== chip) chip.append(button);
      if (ev.start !== undefined) chip.dataset.startTime = String(ev.start);
      if (ev.end !== undefined) chip.dataset.endTime = String(ev.end);
      button.append(node('div',{class:'XuJrye'},(ev.allDay?'終日':'時間未指定')+'、「'+ev.title+'」、カレンダー: テスト'));
      const line = node('span',{class:'KcY3wb','aria-hidden':'true'});
      line.append(node('span',{class:ev.allDay?'WBi6vc':'I0UMhf'},ev.title)); button.append(line);
      document.querySelector('#grid').append(chip);
      let attempts = 0;
      button.onclick = () => {
        window.fixtureChipClicked(ev.id);
        if (++attempts === 1 && ev.ignoreFirstClick) return;
        if (ev.popupQuery) {
          const url = new URL(location.href);
          url.searchParams.set('eid',ev.id); history.replaceState(null,'',url);
        }
        setTimeout(() => {
          document.querySelector('.pdqVLc')?.remove();
          const detail = node('div',{class:'pdqVLc',role:'dialog'});
          const close = node('button',{id:'xDetDlgCloseBu','aria-label':'閉じる'},'×');
          close.onclick = () => detail.remove(); detail.append(close);
          const when = node('div',{id:'xDetDlgWhen'});
          when.append(node('span',{id:'rAECCd',role:'heading'},ev.title),
            node('div',{class:'AzuXid O2VjS'},ev.when || '12月11日（金）'));
          detail.append(when);
          if (ev.link) detail.append(node('a',{href:ev.link},'Google Meet に参加する'));
          if (ev.description) {
            const field = node('div',{id:'xDetDlgDesc'});
            const body = node('span',{}); body.innerHTML = ev.description;
            field.append(node('span',{class:'XuJrye'},'説明:'),body); detail.append(field);
          }
          detail.append(node('div',{id:'xDetDlgLoc'},'この場所は送信しない'),
            node('div',{id:'xDetDlgCal'},'この主催者表示は送信しない'));
          document.body.append(detail);
        },${delay});
      };
    }
  </script></html>`;
}
