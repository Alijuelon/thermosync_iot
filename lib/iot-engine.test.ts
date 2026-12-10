import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isEsp32Online,
  getOnlineDashboardNodes,
  syncAppliancesWithLiveTelemetry,
  clampTemperature,
  buildFullStatePayload,
  formatCommandSummary,
  maskDeviceToken,
  generateDeviceToken,
  getProtocolsByBrand,
  matchMdnsOuiToBrand,
  calculateDailyTelemetryRows,
  createInitialSeedData,
  getIrChannelInfo,
  getActiveChannelsForHub,
  hasMultipleActiveChannels,
  detectSamePinBrandCollision,
  AC_BRANDS,
  DYNAMIC_IR_PROTOCOL_OPTIONS,
  getDynamicProtocolOption,
  matchCapturedProtocolToProfile,
  hasDuplicateProtocolInHub,
  formatFriendlyDeviceName,
  formatFriendlyCommandSummary,
  hasAcDraftChanged,
  formatAcDraftSummary,
  createUniqueApplianceId,
  suggestUniqueRemoteName,
} from './iot-engine';

test('FR-B1: isEsp32Online detects online within 90 seconds and offline after 90 seconds', () => {
  const now = 1_700_000_000_000;
  const seen30sAgo = new Date(now - 30_000).toISOString();
  const seen90sAgo = new Date(now - 90_000).toISOString();
  const seen91sAgo = new Date(now - 91_000).toISOString();

  assert.equal(isEsp32Online(seen30sAgo, now), true);
  assert.equal(isEsp32Online(seen90sAgo, now), true);
  assert.equal(isEsp32Online(seen91sAgo, now), false);
});

test('FR-D1: clampTemperature enforces 16°C to 30°C boundaries', () => {
  assert.equal(clampTemperature(14), 16);
  assert.equal(clampTemperature(16), 16);
  assert.equal(clampTemperature(22.4), 22);
  assert.equal(clampTemperature(30), 30);
  assert.equal(clampTemperature(35), 30);
});

test('FR-D2 & PRD v1.1: buildFullStatePayload sends complete state JSON with assigned GPIO TX pin & 38kHz IRac metadata', () => {
  const mockAppliance = {
    protocol: 'DAIKIN',
    protocolBits: 280,
    irTxPin: 25 as const,
    state: {
      power: true,
      temp: 24,
      mode: 'cool' as const,
      fan: 'auto' as const,
      swing: false,
    },
  };

  const payload = buildFullStatePayload(mockAppliance, { temp: 19, swing: true });
  assert.equal(payload.power, true);
  assert.equal(payload.temp, 19);
  assert.equal(payload.mode, 'cool');
  assert.equal(payload.fan, 'auto');
  assert.equal(payload.swing, true);
  assert.equal(payload.protocol, 'DAIKIN');
  assert.equal(payload.freqKhz, 38);
  assert.equal(payload.gpioTx, 25);
  assert.equal(payload.iracClass, 'IRac');
});

test('FR-A3 & UI 4.E: generateDeviceToken and maskDeviceToken format and hash tokens securely', () => {
  const { token, tokenHash } = generateDeviceToken('1234567890abcdef');
  assert.equal(token, 'esp_tok_1234567890abcdef');
  assert.equal(maskDeviceToken(token), 'esp_tok_••••••••cdef');
  assert.equal(tokenHash.startsWith('sha256_'), true);
});

test('FR-C2 & FR-C3: 3-tier scanner brand lookup and mDNS OUI matching work accurately', () => {
  const daikinProfiles = getProtocolsByBrand('Daikin');
  assert.equal(daikinProfiles.length >= 2, true);
  assert.equal(daikinProfiles[0].protocol, 'DAIKIN');

  const mdnsMatch = matchMdnsOuiToBrand('60:F1:89:4A:21:0C');
  assert.deepEqual(mdnsMatch, { brand: 'Daikin', protocol: 'DAIKIN' });

  const lgMatch = matchMdnsOuiToBrand('LG_Smart_AC2_82F0._lge._tcp.local');
  assert.deepEqual(lgMatch, { brand: 'LG', protocol: 'LG2' });
});

test('KPI Section 2: calculateDailyTelemetryRows satisfies <= 288 rows/day at 5-minute interval', () => {
  assert.equal(calculateDailyTelemetryRows(5), 288);
  assert.equal(
    formatCommandSummary({
      power: false,
      temp: 23,
      mode: 'cool',
      fan: 'auto',
      swing: false,
    }),
    'Power OFF (Standby • 23°C)'
  );
});

test('PRD v1.1: Multi-AC & Multi-Channel IR TX helpers detect active channels, brand collisions, and duplicate protocols', () => {
  const now = 1_700_000_000_000;
  const seed = createInitialSeedData(now);

  assert.equal(seed.esp32Nodes.length, 1);
  assert.equal(seed.appliances.length, 2);

  // Hub 1 (esp32-kamar-utama) has 2 ACs on GPIO 23 and GPIO 25 -> >= 2 active channels
  assert.deepEqual(
    getActiveChannelsForHub(seed.appliances, 'esp32-kamar-utama'),
    [23, 25]
  );
  assert.equal(
    hasMultipleActiveChannels(seed.appliances, 'esp32-kamar-utama'),
    true
  );

  // Single-channel hub fixture -> 1 active channel
  const singleChannelFixtures = [
    { esp32Id: 'esp32-ruang-kerja', irTxPin: 23 as const, protocol: 'PANASONIC_AC' },
    { esp32Id: 'esp32-ruang-kerja', irTxPin: 23 as const, protocol: 'GREE' },
  ];
  assert.deepEqual(
    getActiveChannelsForHub(singleChannelFixtures, 'esp32-ruang-kerja'),
    [23]
  );
  assert.equal(
    hasMultipleActiveChannels(singleChannelFixtures, 'esp32-ruang-kerja'),
    false
  );

  // Channel info lookup
  assert.equal(getIrChannelInfo(25).shortBadge, 'CH 2');

  // Duplicate protocol detection in Hub 1 (2 Daikin units with DAIKIN protocol)
  assert.equal(
    hasDuplicateProtocolInHub(seed.appliances, 'esp32-kamar-utama', 'DAIKIN'),
    true
  );
  assert.equal(
    hasDuplicateProtocolInHub(
      singleChannelFixtures,
      'esp32-ruang-kerja',
      'PANASONIC_AC'
    ),
    false
  );

  // Same-pin brand collision detection (PRD Section 3)
  const collision = detectSamePinBrandCollision(seed.appliances, {
    esp32Id: 'esp32-kamar-utama',
    brand: 'Daikin',
    protocol: 'DAIKIN',
    irTxPin: 23,
  });
  assert.equal(collision?.id, 'ac-daikin-kamar');

  // Choosing GPIO 26 on esp32-kamar-utama has no collision
  const noCollision = detectSamePinBrandCollision(seed.appliances, {
    esp32Id: 'esp32-kamar-utama',
    brand: 'Daikin',
    protocol: 'DAIKIN',
    irTxPin: 26,
  });
  assert.equal(noCollision, null);
});

test('AC brand catalog includes Midea (SKEM) with COOLIX 24-bit primary and MIDEA 48-bit secondary profiles', () => {
  assert.ok(AC_BRANDS.includes('Midea (SKEM)'));
  const skemProfiles = getProtocolsByBrand('Midea (SKEM)');
  assert.equal(skemProfiles.length, 2);
  assert.equal(skemProfiles[0].protocol, 'COOLIX');
  assert.equal(skemProfiles[0].bits, 24);
  assert.equal(skemProfiles[1].protocol, 'MIDEA');
  assert.equal(skemProfiles[1].bits, 48);

  const capturedMidea = matchCapturedProtocolToProfile('MIDEA', 48, '0xA1826FFFFF6C');
  assert.equal(capturedMidea.brand, 'Midea (SKEM)');
  assert.equal(capturedMidea.protocol, 'MIDEA');

  const capturedCoolix = matchCapturedProtocolToProfile('COOLIX', 24, '0xB2BF40');
  assert.equal(capturedCoolix.brand, 'Midea (SKEM)');
  assert.equal(capturedCoolix.protocol, 'COOLIX');
  assert.equal(capturedCoolix.bits, 24);
});

test('getOnlineDashboardNodes hides offline ESP8266 nodes (>90s) and returns only online nodes', () => {
  const now = 1_700_000_000_000;
  const nodes = [
    { id: 'esp-online', lastSeen: new Date(now - 25_000).toISOString() },
    { id: 'esp-offline', lastSeen: new Date(now - 180_000).toISOString() },
    { id: 'esp-empty', lastSeen: '' },
  ];

  const visible = getOnlineDashboardNodes(nodes, now);
  assert.equal(visible.length, 1);
  assert.equal(visible[0].id, 'esp-online');
});

test('syncAppliancesWithLiveTelemetry updates AC state when ESP8266 telemetry is newer and preserves newer Web state', () => {
  const now = 1_700_000_000_000;
  const seed = createInitialSeedData(now);
  const singleApp = {
    ...seed.appliances[0],
    esp32Id: 'esp8266-utama',
    protocol: 'COOLIX',
    state: { power: false, temp: 24, mode: 'cool' as const, fan: 'auto' as const, swing: false },
    lastUpdated: new Date(now - 60_000).toISOString(),
  };

  const nodeWithNewerTelemetry = {
    ...seed.esp32Nodes[0],
    id: 'esp8266-utama',
    liveAcState: {
      power: true,
      temp: 22,
      mode: 'cool' as const,
      fan: 'high' as const,
      protocol: 'COOLIX',
      updatedAt: new Date(now - 10_000).toISOString(),
    },
  };

  const synced = syncAppliancesWithLiveTelemetry([singleApp], [nodeWithNewerTelemetry]);
  assert.equal(synced[0].state.power, true);
  assert.equal(synced[0].state.temp, 22);
  assert.equal(synced[0].state.fan, 'high');

  const nodeWithOlderTelemetry = {
    ...nodeWithNewerTelemetry,
    liveAcState: {
      ...nodeWithNewerTelemetry.liveAcState,
      power: false,
      temp: 26,
      updatedAt: new Date(now - 120_000).toISOString(),
    },
  };

  const preserved = syncAppliancesWithLiveTelemetry([singleApp], [nodeWithOlderTelemetry]);
  assert.equal(preserved[0].state.power, false);
  assert.equal(preserved[0].state.temp, 24);
});

test('DYNAMIC_IR_PROTOCOL_OPTIONS exposes all standard IRremoteESP8266 protocols including KELON168/KELON with COOLIX default', () => {
  const protocols = DYNAMIC_IR_PROTOCOL_OPTIONS.map((o) => o.protocol);
  assert.deepEqual(protocols, [
    'COOLIX',
    'KELON168',
    'KELON',
    'MIDEA',
    'DAIKIN',
    'PANASONIC_AC',
    'LG',
    'SAMSUNG_AC',
    'SHARP_AC',
    'GREE',
    'TCL112AC',
    'HAIER_AC',
    'MITSUBISHI_AC',
  ]);
  assert.equal(DYNAMIC_IR_PROTOCOL_OPTIONS[0].isDefault, true);
  assert.equal(getDynamicProtocolOption('HAIER_AC').brand, 'Haier');
  assert.equal(getDynamicProtocolOption('KELON168').bits, 168);
  assert.equal(getDynamicProtocolOption('UNKNOWN_PROTO').protocol, 'COOLIX');

  const haierCaptured = matchCapturedProtocolToProfile('HAIER_AC', 104, '0xA652');
  assert.equal(haierCaptured.protocol, 'HAIER_AC');
  assert.equal(haierCaptured.brand, 'Haier');

  const kelonCaptured = matchCapturedProtocolToProfile('KELON168', 168, '0x8306');
  assert.equal(kelonCaptured.protocol, 'KELON168');
  assert.equal(kelonCaptured.bits, 168);
});

test('formatFriendlyDeviceName and formatFriendlyCommandSummary translate hardware terms into everyday user language', () => {
  assert.equal(
    formatFriendlyDeviceName('ESP8266 Utama (AC Midea)'),
    'Perangkat Utama (AC Midea)'
  );
  assert.equal(
    formatFriendlyDeviceName('Smart Hub — Kamar Utama'),
    'Kamar Utama'
  );
  assert.equal(formatFriendlyDeviceName(''), 'Perangkat Utama');

  assert.equal(
    formatFriendlyCommandSummary('Aktifkan Mode Learning IR (D6)'),
    'Scan Sinyal Remote'
  );
  assert.equal(
    formatFriendlyCommandSummary('stop_learn_ir'),
    'Hentikan Scan Remote'
  );
  assert.equal(
    formatFriendlyCommandSummary('replay_ir'),
    'Pancar Ulang Sinyal Remote'
  );
  assert.equal(
    formatFriendlyCommandSummary('Kirim Sinyal Uji IR Langsung (D2)'),
    'Tes Sinyal ke AC'
  );
  assert.equal(
    formatFriendlyCommandSummary('Reset Energi Kumulatif (kWh -> 0)'),
    'Reset Pemakaian Listrik (kWh)'
  );
  assert.equal(
    formatFriendlyCommandSummary('[CH 1] Power ON • 24°C • Mode Cool'),
    'Power ON • 24°C • Mode Cool'
  );
});

test('hasAcDraftChanged and formatAcDraftSummary stage multi-step remote changes cleanly before sending', () => {
  const saved = {
    power: true,
    temp: 24,
    mode: 'cool' as const,
    fan: 'auto' as const,
    swing: false,
  };
  assert.equal(hasAcDraftChanged(saved, { ...saved }), false);
  assert.equal(hasAcDraftChanged(saved, { ...saved, temp: 16 }), true);
  assert.equal(hasAcDraftChanged(saved, { ...saved, mode: 'dry' }), true);
  assert.equal(hasAcDraftChanged(saved, { ...saved, swing: true }), true);
  assert.equal(
    formatAcDraftSummary({ ...saved, temp: 16, fan: 'med', swing: true }),
    'ON · Cool · 16°C · Fan Med · Swing'
  );
  assert.equal(
    formatAcDraftSummary({ ...saved, power: false, temp: 16 }),
    'OFF (Standby · 16°C)'
  );
});

test('syncAppliancesWithLiveTelemetry keeps multiple remotes on the same ESP ID and protocol strictly independent', () => {
  const now = 1_700_000_000_000;
  const seed = createInitialSeedData(now);

  const remoteA = {
    ...seed.appliances[0],
    id: 'ac-kamar-1',
    esp32Id: 'esp8266-utama',
    name: 'AC Kamar 1',
    protocol: 'COOLIX',
    state: { power: true, temp: 18, mode: 'cool' as const, fan: 'high' as const, swing: true },
    lastUpdated: new Date(now - 60_000).toISOString(),
  };
  const remoteB = {
    ...seed.appliances[1],
    id: 'ac-kamar-2',
    esp32Id: 'esp8266-utama',
    name: 'AC Kamar 2',
    protocol: 'COOLIX',
    state: { power: false, temp: 26, mode: 'dry' as const, fan: 'low' as const, swing: false },
    lastUpdated: new Date(now - 50_000).toISOString(),
  };

  // Generic hub telemetry (no applianceId) must NOT overwrite sibling remotes sharing esp8266-utama + COOLIX
  const hubWithGenericTelemetry = {
    ...seed.esp32Nodes[0],
    id: 'esp8266-utama',
    liveAcState: {
      power: true,
      temp: 22,
      mode: 'cool' as const,
      fan: 'auto' as const,
      protocol: 'COOLIX',
      updatedAt: new Date(now - 5_000).toISOString(),
    },
  };

  const isolated = syncAppliancesWithLiveTelemetry(
    [remoteA, remoteB],
    [hubWithGenericTelemetry]
  );
  assert.equal(isolated[0].state.temp, 18);
  assert.equal(isolated[0].state.power, true);
  assert.equal(isolated[1].state.temp, 26);
  assert.equal(isolated[1].state.power, false);
  assert.equal(isolated[1].state.mode, 'dry');

  // Targeted telemetry with applianceId updates ONLY that specific remote
  const hubWithTargetedTelemetry = {
    ...hubWithGenericTelemetry,
    liveAcState: {
      ...hubWithGenericTelemetry.liveAcState,
      applianceId: 'ac-kamar-1',
      temp: 16,
      power: true,
    },
  };
  const targeted = syncAppliancesWithLiveTelemetry(
    [remoteA, remoteB],
    [hubWithTargetedTelemetry]
  );
  assert.equal(targeted[0].state.temp, 16);
  assert.equal(targeted[1].state.temp, 26);
  assert.equal(targeted[1].state.power, false);
});

test('createUniqueApplianceId and suggestUniqueRemoteName generate unique IDs and distinct remote names', () => {
  const id1 = createUniqueApplianceId(['ac-1']);
  const id2 = createUniqueApplianceId([id1, 'ac-1']);
  assert.ok(id1.startsWith('ac-'));
  assert.notEqual(id1, id2);
  assert.notEqual(id1, 'ac-1');

  assert.equal(
    suggestUniqueRemoteName('AC Midea (SKEM)', []),
    'AC Midea (SKEM)'
  );
  assert.equal(
    suggestUniqueRemoteName('AC Midea (SKEM)', ['AC Midea (SKEM)']),
    'AC Midea (SKEM) 2'
  );
  assert.equal(
    suggestUniqueRemoteName('AC Midea (SKEM)', ['ac midea (skem)', 'AC Midea (SKEM) 2']),
    'AC Midea (SKEM) 3'
  );
});





