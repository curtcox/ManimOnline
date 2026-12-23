const KINDS = { github: 'GitHub ', subetha: 'subetha ' };

/** A job's triggers: list, add and revoke. `ui` is the jobs panel's parts. */
export function createTriggerList({ cronly, ui }) {
  const list = ui.list('Triggers');
  // A new trigger's URL and secret are credentials: shown once as text, never stored, cleared on the next refresh.
  const receipt = ui.element('pre', '', { className: 'fk-connect-result', 'aria-label': 'New trigger' });

  function row(job, trigger) {
    const { id, verify, rate, revoked } = trigger;
    const item = ui.element('li', `${id} · ${verify ?? 'plain'} · ${rate ?? '—'}/min${revoked ? ' · revoked' : ''}`);
    if (!revoked) item.append(' ', ui.paid('Revoke', 'cronly.triggers.revoke', () => [job, id], { onDone: () => void show(job) }));
    return item;
  }
  function show(job) {
    receipt.textContent = '';
    return ui.attempt(async () => {
      const triggers = await cronly.triggers.list(job);
      list.replaceChildren(...triggers.map(trigger => row(job, trigger)));
      if (!triggers.length) list.append(ui.element('li', 'No triggers.'));
    });
  }
  return Object.freeze({
    nodes: [ui.element('h3', 'Triggers'), list, receipt],
    show,
    /** A paid button that adds a trigger to `job`; `verify` names a sender whose signature cronly checks. */
    addButton: (job, verify) => ui.paid(`Add ${KINDS[verify] ?? ''}trigger`, 'cronly.triggers.create', () => [job, verify ? { verify } : {}], {
      async onDone({ url, secret }) {
        await show(job);
        receipt.textContent = `Copy these now; they are not shown again.\nURL: ${url ?? '—'}${secret ? `\nSecret: ${secret}` : ''}`;
      },
    }),
  });
}
