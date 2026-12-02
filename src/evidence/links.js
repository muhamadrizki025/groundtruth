// @ts-check
// Human-checkable links for every fact. CoinGecko/GeckoTerminal links carry the referral UTM
// recommended by the CoinGecko attribution guide.
const UTM = 'utm_source=groundtruth&utm_medium=referral';

export const links = {
  gtToken: (mint) => ({ label: 'GeckoTerminal token', url: `https://www.geckoterminal.com/solana/tokens/${mint}?${UTM}` }),
  gtPool: (pool) => ({ label: 'GeckoTerminal pool', url: `https://www.geckoterminal.com/solana/pools/${pool}?${UTM}` }),
  cgCoin: (id) => ({ label: 'CoinGecko coin page', url: `https://www.coingecko.com/en/coins/${id}?${UTM}` }),
  cgCategory: (id) => ({ label: 'CoinGecko category', url: `https://www.coingecko.com/en/categories/${id}?${UTM}` }),
  solscanToken: (mint) => ({ label: 'Solscan token', url: `https://solscan.io/token/${mint}` }),
  solscanAccount: (a) => ({ label: 'Solscan account', url: `https://solscan.io/account/${a}` }),
  solscanHolders: (mint) => ({ label: 'Solscan holders', url: `https://solscan.io/token/${mint}#holders` }),
  solscanTx: (sig) => ({ label: 'Solscan tx', url: `https://solscan.io/tx/${sig}` }),
};

export const ATTRIBUTION = {
  text: 'Data provided by CoinGecko',
  url: `https://www.coingecko.com?${UTM}`,
  onchainText: 'On-chain data provided by GeckoTerminal',
  onchainUrl: `https://www.geckoterminal.com?${UTM}`,
  apiText: 'Powered by CoinGecko API',
  apiUrl: `https://www.coingecko.com/en/api?${UTM}`,
  /** one-line plain-text form for CLI / Telegram */
  plain: 'Data provided by CoinGecko (https://www.coingecko.com) - on-chain data by GeckoTerminal (https://www.geckoterminal.com) - Solana RPC reads',
  telegramHtml: `<i>Data provided by <a href="https://www.coingecko.com?${UTM}">CoinGecko</a> · on-chain data by <a href="https://www.geckoterminal.com?${UTM}">GeckoTerminal</a> · Solana RPC</i>`,
};
