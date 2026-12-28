import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseEventConfig } from '../src/event.js';
import { cleanText, normalizeEmail, normalizePhone, validateAllocations, validateLead } from '../src/validation.js';

const event = parseEventConfig(JSON.parse(readFileSync(new URL('../config/event.json', import.meta.url))));
const base = {
  allocations: { 'end-polio-now': 6000, 'stark-ohne-gewalt': 4000 },
  companySlug: 'rechtsanwalt',
  firstName: ' Franz ',
  lastName: 'Beispiel',
  phone: '0151 23456789',
  email: ' Mail@Example.com ',
  consent: true,
};

test('Event-Konfiguration ist gültig', () => {
  assert.equal(event.projects.length, 5);
  assert.equal(event.companies.length, 5);
  assert.equal(event.budget.totalEuro, 10000);
});

test('Event-Konfiguration: Plakate sind KI-gekennzeichnet und vorhanden', async () => {
  const { existsSync } = await import('node:fs');
  for (const p of event.projects) {
    assert.ok(p.label, `Label fehlt: ${p.slug}`);
    assert.equal(p.aiGenerated, true);
    assert.ok(existsSync(new URL(`../public${p.imageUrl}`, import.meta.url)), `Plakat fehlt: ${p.imageUrl}`);
  }
});

test('Event-Konfiguration: doppelte Slugs und krumme Schritte werden abgelehnt', () => {
  const raw = JSON.parse(JSON.stringify(event));
  raw.projects[1].slug = raw.projects[0].slug;
  assert.throws(() => parseEventConfig(raw), /Doppelter Slug/);
  const raw2 = JSON.parse(JSON.stringify(event));
  raw2.budget.stepEuro = 300;
  assert.throws(() => parseEventConfig(raw2), /teilbar/);
});

test('cleanText entfernt Steuerzeichen und normalisiert Leerraum', () => {
  assert.equal(cleanText('  a\u0000b \n c  '), 'ab c');
  assert.equal(cleanText(null), '');
});

test('normalizeEmail', () => {
  assert.equal(normalizeEmail(' Mail@Example.COM '), 'mail@example.com');
  // Leerzeichen (z. B. durch Tablet-Autokorrektur) werden entfernt.
  assert.equal(normalizeEmail('name @gmail.com'), 'name@gmail.com');
  for (const bad of ['', 'x@', '@x.de', 'a@b', 'a@@b.de', null]) assert.equal(normalizeEmail(bad), null, String(bad));
});

test('normalizePhone: deutsche Mobilnummern in verschiedenen Schreibweisen', () => {
  for (const input of ['0151 23456789', '+49 151 23456789', '0049151/23456789', '(0151) 234-56789']) {
    assert.equal(normalizePhone(input).e164, '+4915123456789', input);
  }
});

test('normalizePhone ohne SMS: jede gültige Nummer, auch Festnetz/Ausland', () => {
  assert.equal(normalizePhone('03831 123456').e164, '+493831123456');
  assert.equal(normalizePhone('+43 664 1234567').e164, '+436641234567');
  assert.match(normalizePhone('12').error, /Telefonnummer ist ungültig/);
  assert.match(normalizePhone('').error, /Telefonnummer/);
});

test('normalizePhone mit SMS: nur Mobil aus freigegebenen Ländern', () => {
  const sms = { allowedCountries: ['DE'], requireMobile: true };
  assert.match(normalizePhone('03831 123456', sms).error, /Handynummer an/);
  assert.match(normalizePhone('+43 664 1234567', sms).error, /nicht unterstützt/);
  assert.equal(normalizePhone('+43 664 1234567', { ...sms, allowedCountries: ['DE', 'AT'] }).e164, '+436641234567');
});

test('validateAllocations: exakte Vollverteilung', () => {
  const ok = validateAllocations({ 'end-polio-now': 10000 }, event);
  assert.equal(ok.sum, 10000);
  assert.equal(ok.allocations['trinkwasser-malawi'], 0);
  assert.equal(validateAllocations({ 'end-polio-now': '6.000', 'stark-ohne-gewalt': 4000 }, event).sum, 10000);
});

test('validateAllocations: Fehlerfälle', () => {
  const cases = [
    [{ 'end-polio-now': 9000 }, /noch 1000 € übrig/],
    [{ 'end-polio-now': 10000, 'stark-ohne-gewalt': 100 }, /zu viel/],
    [{ 'end-polio-now': 9950, 'stark-ohne-gewalt': 50 }, /Schritten/],
    [{ 'end-polio-now': -100, 'stark-ohne-gewalt': 10100 }, /Ungültiger Betrag/],
    [{ 'end-polio-now': 1.5 }, /Ungültiger Betrag/],
    [{ unbekannt: 10000 }, /Unbekanntes Projekt/],
    [{}, /Bitte verteile/],
    [null, /fehlt/],
    [[1, 2], /fehlt/],
  ];
  for (const [input, re] of cases) assert.match(validateAllocations(input, event).errors.join(' '), re, JSON.stringify(input));
});

test('validateAllocations: Teilverteilung erlaubt, wenn konfiguriert', () => {
  const partial = { ...event, budget: { ...event.budget, requireFullAllocation: false } };
  assert.equal(validateAllocations({ 'end-polio-now': 500 }, partial).sum, 500);
});

test('validateLead: gültige Eingabe wird normalisiert', () => {
  const { data, fieldErrors } = validateLead(base, event);
  assert.equal(fieldErrors, undefined);
  assert.equal(data.firstName, 'Franz');
  assert.equal(data.email, 'mail@example.com');
  assert.equal(data.phoneE164, '+4915123456789');
});

test('validateLead: sammelt Feldfehler', () => {
  const { fieldErrors } = validateLead({ ...base, companySlug: 'x', consent: false, firstName: '' }, event);
  assert.deepEqual(Object.keys(fieldErrors).sort(), ['companySlug', 'consent', 'firstName']);
  assert.ok(validateLead(null, event).fieldErrors.allocations);
});

test('validateLead: übergroße Budgetverteilung wird vor der Schemaprüfung abgelehnt', () => {
  const tooMany = { fieldErrors: { allocations: 'Zu viele Einträge in der Budgetverteilung.' } };
  const oversized = Object.fromEntries(Array.from({ length: event.projects.length + 1 }, (_, i) => [`p${i}`, null]));
  assert.deepEqual(validateLead({ ...base, allocations: oversized }, event), tooMany);
  assert.deepEqual(validateLead({ ...base, allocations: Array(5000).fill(null) }, event), tooMany);

  // Genau ein Eintrag je Projekt bleibt gültig.
  const [first, ...rest] = event.projects.map((p) => p.slug);
  const full = { [first]: event.budget.totalEuro, ...Object.fromEntries(rest.map((slug) => [slug, 0])) };
  assert.equal(validateLead({ ...base, allocations: full }, event).fieldErrors, undefined);
});
