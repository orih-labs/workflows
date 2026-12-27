const { buildModeOutputs } = require('./lib/command.cjs');

module.exports = async ({ core }) => {
  const outputs = buildModeOutputs({
    event: process.env.EVENT_NAME || '',
    body: process.env.COMMENT_BODY || '',
    prNumber: process.env.PR_NUMBER || '',
    commentId: process.env.COMMENT_ID || '',
  });
  for (const [key, value] of Object.entries(outputs)) {
    core.setOutput(key, value);
  }
  if (outputs.mode === 'unknown') {
    core.warning('OpenCodeReview mention did not match a supported command; no review or action was started.');
  } else {
    core.info(`OpenCodeReview mode: ${outputs.mode}`);
  }
};
