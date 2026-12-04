export type Network = 'testnet' | 'mainnet';

export const DPNS_CONTRACT_ID = 'GWRSAVFMjXx8HpQFaNJMqBV7MBgMK4br5UESsB4S31Ec';

export interface NetworkConfig {
  network: Network;
  /** Id of the dash-sites data contract on this network. */
  contractId: string;
}

/** Set by a bundle built for one network, so that it carries nothing of the others. */
declare const __ONLY_NETWORK__: Network | undefined;

/** Where the dash-sites contract is registered. */
export const DEPLOYMENTS: Partial<Record<Network, NetworkConfig>> = {
  ...((typeof __ONLY_NETWORK__ === 'undefined' || __ONLY_NETWORK__ === 'testnet') && {
    testnet: { network: 'testnet', contractId: 'CjzpdgCPJdLgVZdUu8SNacWVnrhDv34LstjPdBeJ4dT' },
  }),
  ...((typeof __ONLY_NETWORK__ === 'undefined' || __ONLY_NETWORK__ === 'mainnet') && {
    mainnet: { network: 'mainnet', contractId: 'GCSi8NkjXyRpLC7FsEnCfx5ntmWZ16bD2t9zc4JiT4X3' },
  }),
};

/**
 * Where the `dash-sites-social` contract (comments, per-site settings, members, decisions, polls and
 * votes) is registered, read-only. Its owner is the owner of the network's dash-sites contract. Not
 * on mainnet: registering it there is permanent and waits for the decisions in docs/SOCIAL.md §8.
 */
export const SOCIAL_DEPLOYMENTS: Partial<Record<Network, NetworkConfig>> = {
  ...((typeof __ONLY_NETWORK__ === 'undefined' || __ONLY_NETWORK__ === 'testnet') && {
    testnet: { network: 'testnet', contractId: 'FqC3fwcXH3qCJ7NNCUDGLUMfcMjdzUeGAwsCwTTLZVwB' },
  }),
};

/**
 * The config a reader uses. Unlike `networkConfig` it accepts a network with no contract yet:
 * such a reader still proves names, and every name resolves to "no site".
 */
export function readerConfig(network: Network, contractId?: string): NetworkConfig {
  return { network, contractId: contractId || DEPLOYMENTS[network]?.contractId || '' };
}

export function networkConfig(network: Network, contractId?: string): NetworkConfig {
  const config = contractId ? { network, contractId } : DEPLOYMENTS[network];
  if (!config) throw new Error(`dash-sites has no contract on ${network}; pass a contract id`);
  return config;
}
