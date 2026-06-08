import dayjs from 'dayjs';
import { nanoid } from 'nanoid';

export const durationOptions = {
  '1h': { label: '1小时', seconds: 60 * 60 },
  '1d': { label: '1天', seconds: 24 * 60 * 60 },
  '1w': { label: '1周', seconds: 7 * 24 * 60 * 60 },
  '15d': { label: '半个月', seconds: 15 * 24 * 60 * 60 },
  '1m': { label: '1个月', seconds: 30 * 24 * 60 * 60 },
  permanent: { label: '永久', seconds: 99 * 365 * 24 * 60 * 60 }
};

export function normalizeKeyCode(keyCode) {
  return String(keyCode || '').trim().toUpperCase();
}

export function generateKeyCode() {
  const raw = nanoid(20).replace(/_/g, 'A').replace(/-/g, 'B').toUpperCase();
  return raw.match(/.{1,5}/g).join('-');
}

export function getDurationSeconds(durationType, customSeconds) {
  if (durationType === 'custom') {
    const seconds = Number(customSeconds);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new Error('自定义时长不正确');
    }
    return Math.floor(seconds);
  }

  const preset = durationOptions[durationType];
  if (!preset) {
    throw new Error('请选择有效时长');
  }

  return preset.seconds;
}

export function computeExpiresAt(startsAt, durationSeconds) {
  return dayjs(startsAt).add(durationSeconds, 'second').toISOString();
}

export function getLicenseRuntimeStatus(license) {
  if (license.deletedAt) return 'deleted';
  if (license.status === 'disabled') return 'disabled';
  if (license.expiresAt && dayjs().isAfter(dayjs(license.expiresAt))) return 'expired';
  if (license.boundDeviceId) return 'bound';
  return 'unused';
}

export function publicLicense(license) {
  return {
    ...license,
    runtimeStatus: getLicenseRuntimeStatus(license),
    isPermanent: license.durationSeconds >= durationOptions.permanent.seconds
  };
}
