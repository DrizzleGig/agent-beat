const extensions = ['md', 'txt', 'js', 'ts', 'json', 'py', 'sql', 'csv', 'yaml'];
export function sampleExtension(ext = 'md') {
  if (!extensions.includes(ext)) throw new Error('Invalid choice.ext. Expected one of ' + extensions.join(', '));
  return ext;
}

// Validate the whole split before replay. A declaration describes provenance,
// it cannot establish that a reviewer was actually independent.
export function reviewedTasks(input, split) {
  const valid = condition => {
    if (!condition) throw new Error('Invalid task data, duplicate group, or missing independent review declaration');
  };
  const id = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(s);
  const splits = ['calibration', 'holdout'];
  valid(splits.includes(split) && input?.version === 1 && Array.isArray(input.tasks));
  const groups = new Set(), ids = new Set(), samples = [];
  let tasks = 0, observed = 0, prompts = 0, repeated = 0;
  for (const task of input.tasks) {
    valid(id(task?.id) && !groups.has(task.id) && splits.includes(task.split) &&
      task.consent === true && task.redacted === true && task.blindReview === true &&
      ['writing', 'code', 'data'].includes(task.domain) && Array.isArray(task.choices) && task.choices.length);
    groups.add(task.id);
    if (task.split === split) tasks++;
    for (const choice of task.choices) {
      valid(id(choice?.id) && !ids.has(choice.id) && typeof choice.ask === 'boolean' &&
        typeof choice.from === 'string' && typeof choice.to === 'string' && choice.from !== choice.to &&
        (choice.outcome === undefined || typeof choice.outcome === 'string') &&
        (choice.prompts === undefined || (Number.isSafeInteger(choice.prompts) && choice.prompts >= 0)));
      sampleExtension(choice.ext);
      ids.add(choice.id);
      if (task.split !== split) continue;
      samples.push(choice);
      if (choice.prompts !== undefined) {
        observed++;
        prompts += choice.prompts;
        repeated += Math.max(0, choice.prompts - 1);
      }
    }
  }
  valid(tasks > 0);
  return { samples, summary: { split, tasks, choices: samples.length, observed,
    prompts: observed ? prompts : null, repeated: observed ? repeated : null } };
}
