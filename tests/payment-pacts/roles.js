/**
 * Public keys for deterministic, test-only fixture roles.
 *
 * These keys are derived from public seeds and are safe to publish, but they are
 * throwaway testnet/futurenet keys. Never use them on mainnet or with real funds.
 * Secret keys and seeds are never written by the fixture toolkit.
 */

export const ROLE_NAMES = Object.freeze(['buyer', 'seller', 'resolver']);

export const ROLE_PUBLIC_KEYS = Object.freeze({
  testnet: Object.freeze({
    buyer: 'GDNVCDCT5S2BJUOH4TCRPLTZMI7D7J7MSCNLPDA6RU2WMEOSFFYW37YX',
    seller: 'GCBWC2IFYPUUL3RMECP3V4E2LAQHJIBHVI5ITCZIIQ2GPGGNBRBJGHI5',
    resolver: 'GCW3YKL3J64LXAEGZWFVXERZMCVMNLYQ6V4HUXZMD74YFBCYDUZLMYFJ',
  }),
  futurenet: Object.freeze({
    buyer: 'GBGWR7WGEBS7SAIAOLESU6HKWWFIHB2GMHSMTHVK2RTZG42MHDM7ZMFK',
    seller: 'GDA7KU36MMUTSEYLDEQLREW3SEVOCSZBNUPNTJIZVHW625QJEMPPSXBC',
    resolver: 'GAAH6KPDLXIC33CS3DFWA4PJHFESYSUZGOR34CUHNHND24FND5SS5QQ3',
  }),
});
