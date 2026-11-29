export const BASIS_POINTS_SCALE = 10_000;

export function assertSafeInt(value: number, label = 'value'): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe integer, received ${value}`);
  }
  return value;
}

export function assertNonNegativeInt(value: number, label = 'value'): number {
  assertSafeInt(value, label);
  if (value < 0) {
    throw new RangeError(`${label} must be >= 0, received ${value}`);
  }
  return value;
}

export function assertPositiveInt(value: number, label = 'value'): number {
  assertSafeInt(value, label);
  if (value <= 0) {
    throw new RangeError(`${label} must be > 0, received ${value}`);
  }
  return value;
}

export function addCents(...values: number[]): number {
  let sum = 0;
  for (const v of values) {
    assertSafeInt(v, 'cents');
    sum += v;
  }
  return assertSafeInt(sum, 'sum');
}

export function subtractCents(a: number, b: number): number {
  assertSafeInt(a, 'a');
  assertSafeInt(b, 'b');
  return assertSafeInt(a - b, 'difference');
}

export function multiplyCents(unitPriceCents: number, qty: number): number {
  assertNonNegativeInt(unitPriceCents, 'unitPriceCents');
  assertPositiveInt(qty, 'qty');
  return assertSafeInt(unitPriceCents * qty, 'lineGrossCents');
}

/**
 * Calculates a percentage of an integer cent amount using basis points (0..10000).
 * Example: 10% = 1000 bp, 12.5% = 1250 bp.
 */
export function percentOfCents(amountCents: number, basisPoints: number): number {
  assertNonNegativeInt(amountCents, 'amountCents');
  assertNonNegativeInt(basisPoints, 'basisPoints');
  if (basisPoints > BASIS_POINTS_SCALE) {
    throw new RangeError(`basisPoints must be <= ${BASIS_POINTS_SCALE}, received ${basisPoints}`);
  }
  return Math.round((amountCents * basisPoints) / BASIS_POINTS_SCALE);
}

export function clampCents(value: number, min: number, max: number): number {
  assertSafeInt(value, 'value');
  assertSafeInt(min, 'min');
  assertSafeInt(max, 'max');
  if (min > max) {
    throw new RangeError(`min (${min}) cannot exceed max (${max})`);
  }
  return Math.min(max, Math.max(min, value));
}

export function formatCurrency(
  cents: number,
  currency = 'AUD',
  locale = 'en-AU',
): string {
  assertSafeInt(cents, 'cents');
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

export function parseCurrencyToCents(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new RangeError(`Invalid currency number: ${input}`);
    }
    return assertSafeInt(Math.round(input * 100), 'cents');
  }
  const normalized = input.replace(/[^0-9.-]/g, '').trim();
  const parsed = Number(normalized);
  if (!normalized || !Number.isFinite(parsed)) {
    throw new RangeError(`Invalid currency string: "${input}"`);
  }
  return assertSafeInt(Math.round(parsed * 100), 'cents');
}
