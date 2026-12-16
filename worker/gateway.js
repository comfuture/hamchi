// Always select the provider credential explicitly on the shared gateway.
export async function byok(env, provider, alias, endpoint, query) {
  const headers = {
    "cf-aig-byok-alias": alias,
    "cf-aig-no-wholesale": "true",
    "cf-aig-collect-log": "false",
    "cf-aig-skip-cache": "true",
  };
  return env.AI.gateway("default").run(
    [
      {
        provider,
        endpoint,
        headers: { "Content-Type": "application/json", ...headers },
        query,
      },
    ],
    { gateway: { collectLog: false, skipCache: true }, extraHeaders: headers },
  );
}
