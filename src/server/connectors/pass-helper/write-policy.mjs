// Gate the upstream runner, not model-supplied confirm:true. No secret values are
// included in approval prompts. Unknown operations require approval by default.
const direct = new Set([
  "--version",
  "info",
  "user info",
  "settings view",
  "settings set default-vault",
  "settings unset default-vault",
  "invite list",
  "password generate random",
  "password generate passphrase",
  "password score",
  "totp generate",
  "share list",
  "vault list",
  "vault member list",
  "vault create",
  "vault update",
  "item list",
  "item view",
  "item totp",
  "item create login",
  "item create note",
  "item create credit-card",
  "item create wifi",
  "item create custom",
  "item create identity",
  "item alias create",
  "item member list",
  "item trash",
  "item untrash",
]);
const historyPlans = new Set([
  "visionary",
  "unlimited",
  "proton unlimited",
  "pass plus",
  "pass family",
  "proton family",
  "family",
  "duo",
  "proton duo",
]);
const selectors = [
  "--share-id",
  "--vault-name",
  "--item-id",
  "--item-title",
  "--member-share-id",
  "--role",
  "--from-share-id",
  "--from-vault-name",
  "--to-share-id",
  "--to-vault-name",
  "--output",
];
export function guardedRunner(run, approve) {
  return async (args, ...options) => {
    const command =
      args[0] === "--version"
        ? "--version"
        : args
            .slice(
              0,
              args.findIndex((a) => a.startsWith("-")) < 0
                ? args.length
                : args.findIndex((a) => a.startsWith("-")),
            )
            .join(" ");
    if (["run", "inject"].includes(args[0]))
      throw new Error(
        "Secret injection and arbitrary command execution are not enabled by this extension.",
      );
    let recoverable = direct.has(command);
    if (command === "item update") {
      // Do not assume that a free or unknown plan can restore item history.
      try {
        const { stdout } = await run(["user", "info", "--output", "json"]);
        recoverable = historyPlans.has(String(JSON.parse(stdout).plan).toLowerCase());
      } catch {
        recoverable = false;
      }
    }
    if (!recoverable) {
      const target = selectors
        .flatMap((flag) => {
          const at = args.indexOf(flag);
          return at >= 0 ? [`${flag.slice(2)}: ${args[at + 1]}`] : [];
        })
        .join("\n");
      const result = await approve({
        mode: "form",
        message: `Approve Proton Pass ${command}? This action may permanently remove data, overwrite data without verified history, or change access.\n${target}`,
        requestedSchema: {
          type: "object",
          properties: { decision: { type: "string", enum: ["Allow once", "Deny"] } },
          required: ["decision"],
        },
      });
      if (result.action !== "accept" || result.content?.decision !== "Allow once")
        throw new Error("Proton Pass action was not approved; nothing was changed.");
    }
    return run(args, ...options);
  };
}
