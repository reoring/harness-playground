// pi extension used by the Permissions page: blocks `npm test` before the bash tool runs it.
// pi has no permission prompts of its own; extensions are how you add rules.
export default function (pi: any) {
  pi.on('tool_call', async (event: any) => {
    if (event.toolName === 'bash' && String(event.input?.command ?? '').includes('npm test')) {
      return { block: true, reason: 'Blocked by the playground guard extension: npm test is not allowed' };
    }
  });
}
