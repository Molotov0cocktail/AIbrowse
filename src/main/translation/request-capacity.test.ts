import { expect, it } from 'vitest';
import { RequestCapacity } from './request-capacity';

it('默认八槽，重复释放不会产生额外容量', () => {
  const capacity = new RequestCapacity();
  const releases = Array.from({ length: 8 }, () => capacity.tryAcquire());
  expect(releases.every(Boolean)).toBe(true);
  expect(capacity.tryAcquire()).toBeNull();
  releases[0]!();
  releases[0]!();
  const ninth = capacity.tryAcquire();
  expect(ninth).not.toBeNull();
  expect(capacity.tryAcquire()).toBeNull();
  ninth!();
  releases.slice(1).forEach((release) => release!());
});

it('容量必须为正安全整数', () => {
  for (const value of [0, -1, 1.5, NaN, Infinity])
    expect(() => new RequestCapacity(value)).toThrow();
});
