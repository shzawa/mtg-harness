import { browser } from 'wxt/browser';

export type AgendaMode = 'draft' | 'send' | 'off';
export const agendaSettingKeys = ['agendaMode', 'agendaPostingEnabled'];

export async function getAgendaMode(): Promise<AgendaMode> {
  const { agendaMode, agendaPostingEnabled } = await browser.storage.local.get(agendaSettingKeys);
  if (agendaMode === 'draft' || agendaMode === 'send' || agendaMode === 'off') return agendaMode;
  // An earlier preview's opt-in is not consent to send in the new mode.
  return agendaPostingEnabled === false ? 'off' : 'draft';
}
