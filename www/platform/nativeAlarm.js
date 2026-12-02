/**
 * Обёртка над нативным Android-плагином громкого будильника (LunarAlarm).
 * =========================================================================
 *
 * На Android планирует системные AlarmManager.setAlarmClock() будильники,
 * запускающие полноэкранный экран будильника и звук через AUDIO_USAGE_ALARM.
 * В обычном браузере деградирует в безопасные no-op заглушки.
 */

import { getPlugin, isNativePlatform } from './capacitor.js';

function getPluginInstance() {
  if (!isNativePlatform()) return null;
  const plugin = getPlugin('LunarAlarm');
  if (!plugin || typeof plugin.scheduleAlarms !== 'function') return null;
  return plugin;
}

export function isAvailable() {
  return Boolean(getPluginInstance());
}

export async function scheduleAlarms(alarms, labels = {}) {
  const plugin = getPluginInstance();
  if (!plugin) return false;
  try {
    await plugin.scheduleAlarms({
      alarms: Array.isArray(alarms) ? alarms : [],
      labels
    });
    return true;
  } catch {
    return false;
  }
}

export async function cancelAllAlarms() {
  const plugin = getPluginInstance();
  if (!plugin || typeof plugin.cancelAllAlarms !== 'function') return false;
  try {
    await plugin.cancelAllAlarms();
    return true;
  } catch {
    return false;
  }
}

export async function getRingingState() {
  const plugin = getPluginInstance();
  if (!plugin || typeof plugin.getRingingState !== 'function') {
    return { ringing: false, alarm: null };
  }
  try {
    const res = await plugin.getRingingState();
    return {
      ringing: Boolean(res && res.ringing),
      alarm: (res && res.alarm) || null
    };
  } catch {
    return { ringing: false, alarm: null };
  }
}

export async function consumePendingAction() {
  const plugin = getPluginInstance();
  if (!plugin || typeof plugin.consumePendingAction !== 'function') {
    return null;
  }
  try {
    const res = await plugin.consumePendingAction();
    if (!res || !res.hasAction) return null;
    return res;
  } catch {
    return null;
  }
}

export async function snoozeAlarm(minutes = 10) {
  const plugin = getPluginInstance();
  if (!plugin || typeof plugin.snoozeAlarm !== 'function') return false;
  try {
    await plugin.snoozeAlarm({ minutes });
    return true;
  } catch {
    return false;
  }
}

export async function stopAlarm() {
  const plugin = getPluginInstance();
  if (!plugin || typeof plugin.stopAlarm !== 'function') return false;
  try {
    await plugin.stopAlarm();
    return true;
  } catch {
    return false;
  }
}
