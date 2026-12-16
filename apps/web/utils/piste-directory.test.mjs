import assert from 'node:assert/strict';
import test from 'node:test';
import { groupPistesForDirectory } from './piste-directory.ts';

const piste = (id, name, type = 'downhill') => ({ ID: id, Name: name, PisteType: type });

test('groups named segments without losing their individual data', () => {
  const first = piste('1', 'Cuerda Larga');
  const second = piste('2', ' cuerda  larga ');
  const groups = groupPistesForDirectory([first, second]);
  assert.deepEqual(groups, [[first, second]]);
});

test('keeps unnamed segments and different activities separate', () => {
  const first = piste('1', '');
  const second = piste('2', '');
  const ski = piste('3', 'Tubo');
  const sled = piste('4', 'Tubo', 'sledding');
  assert.deepEqual(groupPistesForDirectory([first, second, ski, sled]), [
    [first], [second], [ski], [sled],
  ]);
});

test('does not repeat the same record or merge unnamed records without IDs', () => {
  const named = piste('1', 'Tubo');
  const unnamed = piste('', '');
  const otherUnnamed = piste('', '');
  assert.deepEqual(groupPistesForDirectory([named, named, unnamed, otherUnnamed]), [
    [named], [unnamed], [otherUnnamed],
  ]);
});

test('uses genuine names and references but not generic descriptions or hashes', () => {
  const first = { ...piste('1', ''), Tags: { name: 'Tubo' } };
  const second = { ...piste('2', ''), Tags: { tags: { 'piste:name': 'tubo' } } };
  const unnamed = { ...piste('3', '0123456789abcdef'), Tags: { description: 'Enlace' } };
  const otherUnnamed = { ...piste('4', ''), Tags: { description: 'Enlace' } };
  assert.deepEqual(groupPistesForDirectory([first, second, unnamed, otherUnnamed]), [
    [first, second], [unnamed], [otherUnnamed],
  ]);
});
