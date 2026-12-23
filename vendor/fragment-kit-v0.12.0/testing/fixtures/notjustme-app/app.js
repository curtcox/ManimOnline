// Test fixture only: services with notjustme.us (plain grants) against the fake frame on http://127.0.0.1:8001.
import { createServices, createConnectPanel, createRequestsPanel } from '../../../src/connect/index.js';

const config = { slug: 'nj-fixture', name: 'notjustme fixture', storagePrefix: 'nj-fixture', services: {
  dba: { frame: 'http://127.0.0.1:8001/testing/fixtures/fake-dba/frame/v1/' },
  notjustme: { routes: ['dba'], actions: ['request'], secrets: ['sec_00000000000000000001'] },
  deployments: { 'http://127.0.0.1:8000/testing/fixtures/notjustme-app/': {} },
  budget: { day: 0.25, month: 2 },
} };
const services = await createServices({ config });
const container = document.getElementById('app');
createConnectPanel({ services, container });
createRequestsPanel({ services, container, secrets: [{ id: 'sec_00000000000000000001', label: 'Family recovery key' }] });
window.fixtureServices = services;
