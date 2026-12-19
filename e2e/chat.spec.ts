import { test, expect, type Page, type Browser } from '@playwright/test';

// One journey through the core of the app with two people in separate browsers.
async function signUp(page: Page, name: string, username: string) {
  await page.fill('input[placeholder="Ada Lovelace"]', name);
  await page.fill('input[placeholder="ada"]', username);
  await page.fill('input[type=password]', 'password123');
  await page.click('button[type=submit]');
}
async function send(page: Page, text: string, scope = '') {
  await page.fill(`${scope} .composer-input`.trim(), text);
  await page.keyboard.press('Enter');
}
async function person(browser: Browser) {
  const ctx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { page, errors };
}

test('two people chat, react, thread, DM and join a group in real time', async ({ browser }) => {
  const alice = await person(browser);
  const a = alice.page;

  // First account: lands on the welcome screen and creates an org.
  await a.goto('/');
  await signUp(a, 'Alice Moreno', 'alice');
  await a.waitForURL(/welcome/);
  await a.getByText('Create an organization').click();
  await a.fill('input[placeholder="Acme Inc."]', 'Northwind');
  await a.locator('.modal-foot').getByText('Create').click();
  await a.waitForURL(/\/c\//);
  await expect(a.locator('.conv-head')).toContainText('general');
  await send(a, 'Hello **team**');
  await expect(a.locator('.msg').last()).toContainText('Hello team');

  // Invite link → second person signs up straight into the org.
  const code = await a.evaluate(async () => {
    const orgs = await (await fetch('/api/bootstrap')).json();
    const r = await fetch(`/api/orgs/${orgs.orgs[0].id}/invites`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    return (await r.json()).code as string;
  });
  const bob = await person(browser);
  const b = bob.page;
  await b.goto(`/invite/${code}`);
  await signUp(b, 'Bob Okafor', 'bob');
  await b.waitForURL(/\/o\//);
  await expect(b.locator('.msg').last()).toContainText('Hello team');

  // A mention arrives for Alice in real time.
  await b.fill('.composer-input', 'Thanks @ali');
  await b.locator('.suggest-item').first().click();
  await b.keyboard.type('see you at 3');
  await b.keyboard.press('Enter');
  await expect(a.locator('.msg').last()).toContainText('@Alice Moreno');
  await expect(a.locator('.msg').last()).toContainText('see you at 3');

  // Reaction from Alice shows up for Bob.
  await a.locator('.msg').last().hover();
  await a.locator('.msg').last().locator('.qa-emoji').first().click();
  await expect(b.locator('.msg').last().locator('.reaction:not(.add)')).toHaveCount(1);

  // Thread reply: Bob sees the reply count.
  await a.locator('.msg').last().hover();
  await a.locator('.msg').last().locator('button[title="Reply in thread"]').click();
  await send(a, 'Works for me', '.panel');
  await expect(b.locator('.msg').last()).toContainText('1 reply');

  // Direct message from Bob to Alice.
  await b.evaluate(async () => {
    const boot = await (await fetch('/api/bootstrap')).json();
    const orgId = boot.orgs[0].id;
    const { members } = await (await fetch(`/api/orgs/${orgId}`)).json();
    const alice = members.find((m: any) => m.username === 'alice');
    const dm = await (await fetch(`/api/orgs/${orgId}/dms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userIds: [alice.id] }) })).json();
    history.pushState(null, '', `/o/${boot.orgs[0].slug}/c/${dm.id}`);
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await send(b, 'Private question for you');
  await expect(a.locator('.inbox')).toContainText('Bob Okafor');

  // The DM is end-to-end encrypted: the server only has ciphertext, and Alice reads it after decrypting.
  await expect(b.locator('.msg-system')).toContainText('end-to-end encrypted');
  await expect(b.locator('.e2ee-badge')).toBeVisible();
  await a.locator('.inbox .conv').filter({ hasText: 'Bob Okafor' }).click();
  await expect(a.locator('.msg').last()).toContainText('Private question for you');
  const stored = await a.evaluate(async () => {
    const id = location.pathname.match(/\/c\/(\d+)/)![1];
    const r = await (await fetch(`/api/channels/${id}/messages`)).json();
    const m = r.messages.find((x: any) => !x.system);
    return { body: m.body, hasEnvelope: !!m.e2ee?.ct && !!m.e2ee?.sig };
  });
  expect(stored).toEqual({ body: '', hasEnvelope: true });
  await send(a, 'Encrypted reply');
  await expect(b.locator('.msg').last()).toContainText('Encrypted reply');
  await expect(b.locator('.msg').last()).not.toContainText('couldn’t be decrypted');
  // Read receipts: Bob sees that Alice read his message.
  await expect(a.locator('.seen-by')).toBeVisible();
  // Keys stay on this device across reloads (no password needed).
  await a.reload();
  await expect(a.locator('.msg').filter({ hasText: 'Private question for you' })).toHaveCount(1);
  const dmPath = new URL(a.url()).pathname;

  // A new device: signing in with the password unlocks the keys from the encrypted backup.
  const phone = await person(browser);
  await phone.page.goto('/login');
  await phone.page.fill('input[autocomplete=username]', 'bob');
  await phone.page.fill('input[type=password]', 'password123');
  await phone.page.click('button[type=submit]');
  await phone.page.waitForURL(/\/o\//);
  await phone.page.goto(dmPath);
  await expect(phone.page.locator('.msg').filter({ hasText: 'Encrypted reply' })).toHaveCount(1);
  expect(phone.errors, 'page errors on the new device').toEqual([]);


  // Alice starts an interest group; Bob finds and joins it.
  await a.locator('.inbox a[title="Groups"]').click();
  await a.getByText('Start a group').click();
  await a.fill('input[placeholder="Climbing"]', 'Climbing');
  await a.locator('.modal-foot').getByText('Create group').click();
  await a.waitForURL(/\/g\//);
  await b.locator('.inbox a[title="Groups"]').click();
  await b.getByText('Climbing').first().click();
  await b.getByRole('button', { name: /^Join/ }).first().click();
  await expect(b.locator('.inbox')).toContainText('Climbing');

  // Appearance: switching theme updates the page immediately and persists.
  await a.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
  await a.locator('.settings-nav').getByText('Appearance').click();
  await a.locator('.theme-card').getByText('Charcoal').click();
  await expect(a.locator('html')).toHaveAttribute('data-theme', 'dark');
  await a.reload();
  await expect(a.locator('html')).toHaveAttribute('data-theme', 'dark');

  expect(alice.errors, 'page errors for alice').toEqual([]);
  expect(bob.errors, 'page errors for bob').toEqual([]);

  // An admin resets Bob's forgotten password: he signs in, gets new keys automatically and can keep messaging,
  // but messages from before the reset stay unreadable (nobody can open them).
  const temp = await a.evaluate(async () => {
    const { members } = await (await fetch(`/api/orgs/${(await (await fetch('/api/bootstrap')).json()).orgs[0].id}`)).json();
    const bobId = members.find((m: any) => m.username === 'bob').id;
    return (await (await fetch(`/api/admin/users/${bobId}/reset-password`, { method: 'POST' })).json()).password as string;
  });
  const reset = await person(browser);
  await reset.page.goto('/login');
  await reset.page.fill('input[autocomplete=username]', 'bob');
  await reset.page.fill('input[type=password]', temp);
  await reset.page.click('button[type=submit]');
  await reset.page.waitForURL(/\/o\//);
  await expect(reset.page.locator('.toast')).toContainText('new encryption keys');
  await reset.page.goto(dmPath);
  await expect(reset.page.locator('.decrypt-note').first()).toContainText('keys you’ve since reset');
  await a.goto(dmPath);
  await send(reset.page, 'Back with new keys');
  await expect(a.locator('.msg').last()).toContainText('Back with new keys');
  await expect(a.locator('.e2ee-banner.alert')).toContainText('security key changed');
  expect(reset.errors, 'page errors after the reset').toEqual([]);
});

test('polls, saved messages, scheduling and security settings', async ({ browser }) => {
  const carol = await person(browser);
  const c = carol.page;
  await c.goto('/signup');
  await signUp(c, 'Carol Diaz', 'carol');
  await c.waitForURL(/welcome/);
  await c.getByText('Create an organization').click();
  await c.fill('input[placeholder="Acme Inc."]', 'Polls Inc');
  await c.locator('.modal-foot').getByText('Create').click();
  await c.waitForURL(/\/c\//);

  // Poll: create, vote, see the result.
  await c.getByRole('button', { name: 'Add' }).click();
  await c.locator('.menu').getByText('Poll', { exact: true }).click();
  await c.fill('input[placeholder="Where should we get lunch?"]', 'Lunch?');
  await c.fill('input[placeholder="Option 1"]', 'Tacos');
  await c.fill('input[placeholder="Option 2"]', 'Ramen');
  await c.getByRole('button', { name: 'Post poll' }).click();
  await c.locator('.poll-option').filter({ hasText: 'Ramen' }).click();
  await expect(c.locator('.poll-option.mine')).toContainText('100%');

  // Save for later shows up on the Saved page.
  await send(c, 'Remember this one');
  const msg = c.locator('.msg').filter({ hasText: 'Remember this one' });
  await msg.hover();
  await msg.locator('button[title="More"]').click();
  await c.getByText('Save for later').click();
  await c.locator('.inbox a[title="Saved"]').click();
  await expect(c.locator('.saved-list')).toContainText('Remember this one');

  // Schedule a message for tomorrow; it waits on the Scheduled tab.
  await c.locator('.inbox .conv').filter({ hasText: 'general' }).filter({ hasNot: c.locator('.conv-group') }).click();
  await c.fill('.composer-input', 'Good morning, future');
  await c.getByRole('button', { name: 'Schedule for later' }).click();
  await c.getByText('Tomorrow (9 AM)').click();
  await c.locator('.inbox a[title="Saved"]').click();
  await c.getByText('Scheduled', { exact: true }).click();
  await expect(c.locator('.activity-list')).toContainText('Good morning, future');

  // Security settings: encryption is active, 2FA can be started.
  await c.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
  await c.locator('.settings-nav').getByText('Security').click();
  await expect(c.locator('.settings-pane')).toContainText('Active on this device');
  await c.getByRole('button', { name: 'Set up' }).click();
  await expect(c.locator('.totp-setup img')).toBeVisible();

  expect(carol.errors, 'page errors').toEqual([]);
});
