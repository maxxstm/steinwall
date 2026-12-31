// Site configuration. Fill in after deployment (see docs/LAUNCH.md).
window.STEINWALL = {
  // Backend base URL (the Cloudflare Worker in backend/worker). Empty: counter and checkout stay hidden.
  apiUrl: "https://api.steinwall.dev",
  // Public GitHub repository "owner/name" used in the install commands.
  githubRepo: "maxxstm/steinwall",
  // Only add listing URLs after a real listing and fresh install have been verified.
  listings: { claude: null, codexLite: null },
};
