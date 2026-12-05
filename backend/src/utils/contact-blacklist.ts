export type BlacklistRule = {
  id?: number | string;
  field?: string | null;
  rule?: string | null;
};

export type BlacklistLogger = { warn(message: string): void };

/**
 * Returns the first Contact settings blacklist rule whose pattern matches its field
 * of the message, or null when none does.
 *
 * Each rule is compiled on its own: a rule that is blank or not a valid regular
 * expression (e.g. `(foo`) is logged and skipped, so one bad entry cannot make
 * every submission fail.
 */
export function findBlacklistMatch(
  rules: BlacklistRule[] | null | undefined,
  data: Record<string, unknown>,
  log: BlacklistLogger
): BlacklistRule | null {
  for (const rule of rules ?? []) {
    if (typeof rule?.rule !== 'string' || rule.rule === '' || typeof rule.field !== 'string') {
      log.warn(`Contact blacklist rule ${rule?.id} is incomplete and is skipped.`);
      continue;
    }
    let pattern: RegExp;
    try {
      pattern = new RegExp(rule.rule);
    } catch (error) {
      log.warn(
        `Contact blacklist rule ${rule.id} (field ${rule.field}) is not a valid regular expression and is skipped: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      continue;
    }
    if (pattern.test(String(data[rule.field]))) return rule;
  }
  return null;
}
