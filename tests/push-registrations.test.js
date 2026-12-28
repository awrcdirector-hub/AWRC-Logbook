const { test } = require('node:test');
const assert = require('node:assert/strict');
const { nameKey, saveRegistration, matchingRegistrations } = require('../push-registrations');

test('keeps all devices belonging to the same person and normalises whitespace and case', () => {
  let registrations = saveRegistration([], 'Test Athlete', {endpoint:'https://push.example/a'});
  registrations = saveRegistration(registrations, ' test  athlete ', {endpoint:'https://push.example/b'});
  assert.equal(registrations.length, 2);
  assert.equal(matchingRegistrations(registrations, ['TEST ATHLETE']).length, 2);
  assert.equal(matchingRegistrations(registrations, ['Someone Else']).length, 0);
  assert.equal(nameKey(' Test  Athlete '), 'test athlete');
});

test('automatic recovery cannot reassign an existing device; explicit registration can', () => {
  let registrations = saveRegistration([], 'A', {endpoint:'https://push.example/a'});
  const before = registrations[0];
  assert.equal(saveRegistration(registrations, 'B', before.subscription, true), null);
  registrations = saveRegistration(registrations, 'B', before.subscription);
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].id, before.id);
  assert.equal(matchingRegistrations(registrations, ['A']).length, 0);
  assert.equal(matchingRegistrations(registrations, ['B']).length, 1);
});

test('restoration adds back only the missing endpoint, and delivery deduplicates endpoints', () => {
  let registrations = saveRegistration([], 'A', {endpoint:'https://push.example/a'}, true);
  registrations = saveRegistration(registrations, 'A', {endpoint:'https://push.example/b'}, true);
  assert.equal(matchingRegistrations([...registrations, registrations[0]], ['A', 'A']).length, 2);
});
