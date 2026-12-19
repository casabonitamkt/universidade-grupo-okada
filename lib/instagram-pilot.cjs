'use strict';

function configuredPilotPairs(env = process.env) {
  return [
    { account: env.INSTAGRAM_PILOT_ACCOUNT_ID, tester: env.INSTAGRAM_PILOT_TEST_SENDER_ID, label: 'casa_bonita' },
    { account: env.INSTAGRAM_PILOT_SIERRA_ACCOUNT_ID, tester: env.INSTAGRAM_PILOT_SIERRA_TEST_SENDER_ID, label: 'sierra' },
    { account: env.INSTAGRAM_PILOT_OUTLET_ACCOUNT_ID, tester: env.INSTAGRAM_PILOT_OUTLET_TEST_SENDER_ID, label: 'outlet' },
  ].filter(({ account, tester }) => account || tester);
}

module.exports = { configuredPilotPairs };
