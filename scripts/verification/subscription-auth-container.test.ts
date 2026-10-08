import { test } from 'node:test';
import { verifySubscriptionAuthContainer } from './subscription-auth-container.js';

const releasePackage = process.env['COFORM_SUBSCRIPTION_AUTH_CONTAINER_PACKAGE'];
test('old committed subscription image cannot reuse retired token bytes; fresh disconnected host requires new sign-in', { skip: !releasePackage, timeout: 180_000 }, async context => {
  const report = await verifySubscriptionAuthContainer({ releasePackage: releasePackage!, expectedImageId: 'sha256:4663f68d3ddaafc7edb883d7df6646350ba9c11b559a9972914f7e20103a6905', expectedRevision: '6c52748e68c7a790bd4c9f1be00e12f526c30ef8' }, { deadline: Date.now() + 150_000 });
  context.diagnostic(JSON.stringify(report));
});
