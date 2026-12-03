/**
 * Локальные уведомления Android.
 * =========================================================================
 *
 * Полностью заменяет Service Worker расширения Chrome (`chrome.alarms` +
 * `chrome.notifications`). Планирование выполняется через нативный плагин
 * @capacitor/local-notifications, который внутри использует AlarmManager:
 *
 *   - ежедневные чекпоинты (Утро / День / Вечер);
 *   - лунные будильники (по номеру лунных суток 1..30 и по конкретной дате).
 *
 * Важная особенность Android: `setRepeating` в плагине вычисляет период как
 * (дата первого срабатывания − сейчас), что даёт накопление дрейфа. Поэтому
 * здесь используется точный подход: на каждый чекпоинт планируется серия
 * одноразовых alarm'ов с точным временем на N дней вперёд. Серия
 * пересобирается при каждом запуске/возврате в приложение, поэтому горизонт
 * постоянно скользит и расписание никогда не устаревает.
 */

import { getPlugin, addPluginListener } from './capacitor.js';

/** Канал ежедневных сводок. */
export const CHANNEL_CHECKPOINT = 'lunar_checkpoint_v2';
/** Канал лунного будильника. */
export const CHANNEL_ALARM = 'lunar_alarm_v2';

/** Важность канала: 5 = IMPORTANCE_HIGH (звук + вибрация). */
const IMPORTANCE_HIGH = 5;
/** Видимость на экране блокировки: 1 = VISIBILITY_PUBLIC. */
const VISIBILITY_PUBLIC = 1;

/** Сколько дней вперёд планируются ежедневные чекпоинты. */
export const CHECKPOINT_HORIZON_DAYS = 14;
/** Сколько будущих срабатываний планируется для ежемесячного лунного будильника. */
export const ALARM_HORIZON_OCCURRENCES = 3;

/** Базовые идентификаторы уведомлений (Android: 32-битный int). */
const CHECKPOINT_ID_BASE = 100000;
const ALARM_ID_BASE = 200000;

/**
 * Возвращает нативный плагин LocalNotifications либо null.
 */
function getPluginInstance() {
  const plugin = getPlugin('LocalNotifications');
  if (!plugin || typeof plugin.schedule !== 'function') return null;
  return plugin;
}

/**
 * true, если локальные уведомления доступны в текущем окружении.
 */
export function isAvailable() {
  return Boolean(getPluginInstance());
}

/**
 * Запрашивает разрешение на показ уведомлений (Android 13+ и раньше).
 *
 * @returns {Promise<'granted'|'denied'|'prompt'|'unavailable'>}
 */
export async function requestPermission() {
  const plugin = getPluginInstance();
  if (!plugin || typeof plugin.requestPermissions !== 'function') return 'unavailable';
  try {
    const result = await plugin.requestPermissions();
    return (result && result.display) || 'prompt';
  } catch {
    return 'denied';
  }
}

const LEGACY_CHANNELS = ['lunar_checkpoint', 'lunar_alarm'];
const DELIVERED_GUARD_TTL_MS = 5 * 60 * 1000;
let legacyChannelsCleaned = false;
const recentlyDeliveredIds = new Map();

function pruneRecentlyDelivered(now = Date.now()) {
  for (const [id, expiresAt] of recentlyDeliveredIds.entries()) {
    if (!Number.isFinite(expiresAt) || expiresAt <= now) {
      recentlyDeliveredIds.delete(id);
    }
  }
}

/**
 * Помечает уведомление как только что доставленное, чтобы немедленная
 * пересборка расписания не удалила его с экрана блокировки и из шторки.
 *
 * @param {number} id
 */
export function markNotificationDelivered(id) {
  if (!Number.isFinite(id)) return;
  const now = Date.now();
  pruneRecentlyDelivered(now);
  recentlyDeliveredIds.set(id, now + DELIVERED_GUARD_TTL_MS);
}

/**
 * Возвращает список уведомлений, уже отображаемых в шторке / на экране блокировки.
 *
 * @returns {Promise<Array<object>>}
 */
export async function getDelivered() {
  const plugin = getPluginInstance();
  if (!plugin || typeof plugin.getDeliveredNotifications !== 'function') return [];
  try {
    const result = await plugin.getDeliveredNotifications();
    return result && Array.isArray(result.notifications) ? result.notifications : [];
  } catch {
    return [];
  }
}

/**
 * Создаёт каналы уведомлений (Android 8+). Без канала уведомление не придёт.
 */
export async function ensureChannels(labels = {}) {
  const plugin = getPluginInstance();
  if (!plugin || typeof plugin.createChannel !== 'function') return;

  const checkpointName = labels.checkpointChannelName || 'Ежедневные сводки ритма';
  const checkpointDescription =
    labels.checkpointChannelDescription || 'Краткая сводка лунного ритма на утро, день и вечер.';
  const alarmName = labels.alarmChannelName || 'Лунный будильник';
  const alarmDescription =
    labels.alarmChannelDescription || 'Напоминания, привязанные к лунным суткам или конкретной дате.';

  if (!legacyChannelsCleaned && typeof plugin.deleteChannel === 'function') {
    legacyChannelsCleaned = true;
    for (const legacyId of LEGACY_CHANNELS) {
      try {
        await plugin.deleteChannel({ id: legacyId });
      } catch {
        /* ignore */
      }
    }
  }

  try {
    await plugin.createChannel({
      id: CHANNEL_CHECKPOINT,
      name: checkpointName,
      description: checkpointDescription,
      importance: IMPORTANCE_HIGH,
      visibility: VISIBILITY_PUBLIC,
      lights: true,
      lightColor: '#EAB32E',
      vibration: true
    });
  } catch {
    /* ignore */
  }

  try {
    await plugin.createChannel({
      id: CHANNEL_ALARM,
      name: alarmName,
      description: alarmDescription,
      importance: IMPORTANCE_HIGH,
      visibility: VISIBILITY_PUBLIC,
      lights: true,
      lightColor: '#E65100',
      vibration: true
    });
  } catch {
    /* ignore */
  }
}

function resolvePendingTimestampMs(item) {
  const rawAt = item?.schedule?.at ?? item?.extra?.at;
  if (rawAt instanceof Date) {
    const ms = rawAt.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof rawAt === 'number' && Number.isFinite(rawAt)) {
    return rawAt;
  }
  if (typeof rawAt === 'string' && rawAt.trim()) {
    const parsed = Date.parse(rawAt);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Отменяет только реально ожидающие будущие уведомления, не затрагивая уже
 * доставленные карточки в шторке и на экране блокировки.
 *
 * Важно: в Android вызов LocalNotifications.cancel({ id }) дополнительно
 * вызывает NotificationManager.cancel(id) и стирает показанное уведомление,
 * поэтому уже сработавшие / доставленные ID передавать туда нельзя.
 */
export async function cancelAll(knownIds = []) {
  const plugin = getPluginInstance();
  if (!plugin || typeof plugin.cancel !== 'function') return;

  const now = Date.now();
  pruneRecentlyDelivered(now);

  const protectedIds = new Set(recentlyDeliveredIds.keys());
  const deliveredList = await getDelivered();
  for (const item of deliveredList) {
    if (item && Number.isFinite(item.id)) {
      protectedIds.add(item.id);
    }
  }

  const idsToCancel = new Set();
  if (typeof plugin.getPending === 'function') {
    try {
      const pending = await plugin.getPending();
      const pendingList = pending && Array.isArray(pending.notifications) ? pending.notifications : [];
      for (const item of pendingList) {
        if (!item || !Number.isFinite(item.id)) continue;
        if (protectedIds.has(item.id)) continue;
        const triggerMs = resolvePendingTimestampMs(item);
        // Не отменяем задачи, момент срабатывания которых уже наступил (<= now),
        // чтобы не стереть уведомление в момент его показа системой.
        if (triggerMs !== null && triggerMs <= now) continue;
        idsToCancel.add(item.id);
      }
    } catch {
      /* ignore */
    }
  } else {
    for (const id of knownIds) {
      if (Number.isFinite(id) && !protectedIds.has(id)) {
        idsToCancel.add(id);
      }
    }
  }

  if (!idsToCancel.size) return;

  try {
    await plugin.cancel({
      notifications: Array.from(idsToCancel).map((id) => ({ id }))
    });
  } catch {
    /* ignore */
  }
}

/**
 * Планирует набор уведомлений.
 *
 * @param {Array<object>} notifications Описания в формате LocalNotificationSchema.
 * @returns {Promise<number[]>} Идентификаторы запланированных уведомлений.
 */
export async function schedule(notifications) {
  const plugin = getPluginInstance();
  if (!plugin || !Array.isArray(notifications) || !notifications.length) return [];

  const valid = notifications.filter(
    (item) =>
      item &&
      Number.isFinite(item.id) &&
      item.title &&
      item.schedule &&
      item.schedule.at instanceof Date &&
      !Number.isNaN(item.schedule.at.getTime())
  );
  if (!valid.length) return [];

  try {
    const result = await plugin.schedule({ notifications: valid });
    const scheduled = result && Array.isArray(result.notifications) ? result.notifications : [];
    return scheduled.map((item) => item.id).filter((id) => Number.isFinite(id));
  } catch {
    return [];
  }
}

/**
 * Подписка на нажатие по уведомлению в шторке.
 *
 * Payload нативного плагина: { actionId, notification } — где notification
 * содержит переданные при планировании поля, включая `extra`.
 *
 * @param {Function} callback Получает объект { id, title, body, extra }.
 * @returns {{ remove: () => Promise<void> }}
 */
export function onNotificationTapped(callback) {
  return addPluginListener('LocalNotifications', 'localNotificationActionPerformed', (payload) => {
    const notification = (payload && payload.notification) || {};
    const extra = notification.extra || {};
    callback({
      id: notification.id,
      title: notification.title || '',
      body: notification.body || '',
      extra
    });
  });
}

/**
 * Подписка на момент срабатывания уведомления (без нажатия).
 *
 * @param {Function} callback Получает объект { id, title, body, extra }.
 * @returns {{ remove: () => Promise<void> }}
 */
export function onNotificationReceived(callback) {
  return addPluginListener('LocalNotifications', 'localNotificationReceived', (notification) => {
    const schema = notification || {};
    if (Number.isFinite(schema.id)) {
      markNotificationDelivered(schema.id);
    }
    callback({
      id: schema.id,
      title: schema.title || '',
      body: schema.body || '',
      extra: schema.extra || {}
    });
  });
}

/**
 * Возвращает список ожидающих (запланированных) уведомлений.
 *
 * @returns {Promise<Array<object>>}
 */
export async function getPending() {
  const plugin = getPluginInstance();
  if (!plugin || typeof plugin.getPending !== 'function') return [];
  try {
    const result = await plugin.getPending();
    return result && Array.isArray(result.notifications) ? result.notifications : [];
  } catch {
    return [];
  }
}

/**
 * Проверяет, разрешены ли точные alarm'ы (Android 12+).
 *
 * Без этого разрешения система переводит будильники в «неточный» режим и
 * время срабатывания может смещаться на десятки минут.
 *
 * @returns {Promise<'granted'|'denied'|'unknown'>}
 */
export async function checkExactAlarmPermission() {
  const plugin = getPluginInstance();
  if (!plugin || typeof plugin.checkExactNotificationSetting !== 'function') return 'unknown';
  try {
    const result = await plugin.checkExactNotificationSetting();
    return (result && result.exact_alarm) || 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Открывает системный экран разрешения точных alarm'ов (Android 12+).
 *
 * @returns {Promise<'granted'|'denied'|'unknown'>}
 */
export async function requestExactAlarmPermission() {
  const plugin = getPluginInstance();
  if (!plugin || typeof plugin.changeExactNotificationSetting !== 'function') return 'unknown';
  try {
    const result = await plugin.changeExactNotificationSetting();
    return (result && result.exact_alarm) || 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Идентификатор уведомления для ежедневного чекпоинта.
 * Привязывается к конкретной календарной дате (если передана), чтобы
 * непрочитанная карточка сегодняшней сводки не затиралась при пересборке
 * расписания после смены суток.
 *
 * @param {number} slotIndex Индекс слота (0 — утро, 1 — день, 2 — вечер).
 * @param {number} dayOffset Смещение в днях от текущего.
 * @param {Date} [atDate] Целевая дата/время чекпоинта.
 */
export function checkpointNotificationId(slotIndex, dayOffset, atDate = null) {
  const safeSlot = Math.max(0, Math.min(9, Number(slotIndex) || 0));
  if (atDate instanceof Date && !Number.isNaN(atDate.getTime())) {
    const utcDay = Math.floor(
      Date.UTC(atDate.getFullYear(), atDate.getMonth(), atDate.getDate()) / 86400000
    );
    return CHECKPOINT_ID_BASE + safeSlot * 200000 + (((utcDay % 100000) + 100000) % 100000);
  }
  return CHECKPOINT_ID_BASE + safeSlot * 1000 + (Number(dayOffset) || 0);
}

/**
 * Уникальный детерминированный int32-идентификатор для каждого срабатывания
 * будильника по паре (reminderId, triggerAtMs), чтобы следующее повторение
 * никогда не перезаписывало уже доставленную карточку в шторке/на экране блокировки.
 *
 * Диапазон: 1_000_000..2_000_999_999 (не пересекается с чекпоинтами,
 * NOTIF_ID = 8801 и SNOOZE_ALARM_ID = 990001).
 *
 * @param {string|number} reminderKey Идентификатор напоминания (или индекс).
 * @param {number} triggerAtMs Время срабатывания в мс (или индекс срабатывания).
 * @param {number} [occurrenceIndex=0] Дополнительный индекс срабатывания.
 */
export function alarmNotificationId(reminderKey, triggerAtMs, occurrenceIndex = 0) {
  if (typeof reminderKey === 'number' && !Number.isFinite(triggerAtMs)) {
    return ALARM_ID_BASE + reminderKey * 100 + (Number(occurrenceIndex) || 0);
  }
  const timeBucket = Number.isFinite(triggerAtMs)
    ? Math.floor(triggerAtMs / 1000)
    : Number(occurrenceIndex) || 0;
  const seed = `${String(reminderKey ?? 'rem')}|${timeBucket}|${Number(occurrenceIndex) || 0}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return 1000000 + ((hash >>> 0) % 2000000000);
}
