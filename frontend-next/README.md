# Pactum Next.js host

Run `npm ci` at the repository root, then `npm run dev -w frontend-next`. Open [http://localhost:5001](http://localhost:5001).

The host reuses the React application in `frontend` and imports the dashboard and wizard from `frontend-dashboard-remote` and `frontend-wizard-remote`. Both remotes remain independent Vite applications for existing deployments. The Next host resolves them locally with a shared wallet context and query client, so ports 5174 and 5175 are unnecessary for this host.

Install the repository's root and frontend workspace dependencies first. The Next configuration reads `VITE_*` settings from the frontend environment. API and Stellar services remain separate. The default API endpoint is `http://localhost:3000`.

The wizard's validation worker is bundled as a same-origin worker by webpack. The existing Vite deployment keeps its cross-origin worker handling.
