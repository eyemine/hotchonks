import { useEffect, useRef, useState } from "react";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Loader2, AlertTriangle, RefreshCw, Database, Radio } from "lucide-react";
import { EnvioGraphQLRequestError, envioQuery, ENVIO_CONTRACT } from "@/utils/envioApi";

interface SidecarDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tokenId: string;
  name: string;
  /** Chain the token lives on. Persisted alongside tokenId. */
  chain?: "Base" | "Zora";
}

interface MetadataRow {
  key: string;
  value: string;
}

interface MetadataResponse {
  Metadata: MetadataRow[];
}

interface CachedHud {
  rows: MetadataRow[];
  fetchedAt: number;
  name: string;
  chain: string;
}

interface AttestationDoc {
  attester: string;
  subject: string;
  kind: string;
  contentHash: string;
  ref?: string;
  timestamp: number;
}

interface AttestationRec {
  document: AttestationDoc;
  ipfsCid?: string | null;
  anchorTx?: string | null;
  anchored?: boolean;
}

// ghostagent.ninja attestation portal — subject is the NFT's CAIP-19 id
const ATTEST_API = "https://ghostagent.ninja/api/attest";
const CHAIN_IDS: Record<string, number> = { Base: 8453, Zora: 7777777 };

const STORAGE_PREFIX = "sidecar:hud:";
const LAST_KEY = "sidecar:last";
const RAW_OPEN_KEY = "sidecar:rawOpen";

const cacheKey = (chain: string, tokenId: string) =>
  `${STORAGE_PREFIX}${chain.toLowerCase()}:${tokenId}`;

function readCache(chain: string, tokenId: string): CachedHud | null {
  try {
    const raw = localStorage.getItem(cacheKey(chain, tokenId));
    return raw ? (JSON.parse(raw) as CachedHud) : null;
  } catch {
    return null;
  }
}

function writeCache(chain: string, tokenId: string, value: CachedHud) {
  try {
    localStorage.setItem(cacheKey(chain, tokenId), JSON.stringify(value));
  } catch {
    /* ignore quota / serialization errors */
  }
}

function writeLast(chain: string, tokenId: string, name: string) {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ chain, tokenId, name }));
  } catch {
    /* ignore */
  }
}

const BIGINT_QUERY = /* GraphQL */ `
  query GetSidecarMetadata($tokenIds: [BigInt!]) {
    Metadata(where: { tokenId: { _in: $tokenIds } }) {
      tokenId
      key
      value
    }
  }
`;

const NUMERIC_QUERY = /* GraphQL */ `
  query GetSidecarMetadata($tokenIds: [numeric!]) {
    Metadata(where: { tokenId: { _in: $tokenIds } }) {
      tokenId
      key
      value
    }
  }
`;

async function fetchSidecarMetadata(tokenId: string) {
  try {
    return await envioQuery<MetadataResponse>(BIGINT_QUERY, {
      tokenIds: [tokenId],
    });
  } catch (error) {
    const isTypeMismatch =
      error instanceof EnvioGraphQLRequestError &&
      error.errors.some((entry) =>
        /declared as '\[BigInt!\]'.*expected|declared as "\[BigInt!\]".*expected|\[numeric!\]/i.test(
          entry.message,
        ),
      );

    if (!isTypeMismatch) throw error;

    return envioQuery<MetadataResponse>(NUMERIC_QUERY, {
      tokenIds: [tokenId],
    });
  }
}


function LoadingState() {
  return (
    <div className="flex flex-col items-center justify-center py-10 space-y-4">
      <div className="relative">
        <Loader2 className="h-8 w-8 animate-spin text-slate-500" />
        <div className="absolute inset-0 h-8 w-8 animate-ping rounded-full bg-slate-500/20" />
      </div>
      <div className="text-center space-y-1">
        <p className="text-sm font-medium text-slate-300">Fetching on-chain metadata</p>
        <p className="text-xs text-slate-500">Envio indexer · real-time GraphQL query</p>
      </div>
      <div className="w-full space-y-3">
        {[1, 2, 3].map((i) => (
          <div key={i} className="rounded border border-slate-800 bg-slate-900/30 p-3 animate-pulse">
            <div className="h-3 w-24 bg-slate-800 rounded mb-2" />
            <div className="h-4 w-full bg-slate-800 rounded" />
          </div>
        ))}
      </div>
    </div>
  );
}

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center py-8 space-y-4">
      <div className="rounded-full bg-red-950/40 p-3 border border-red-900/50">
        <AlertTriangle className="h-6 w-6 text-red-400" />
      </div>
      <div className="text-center space-y-1">
        <p className="text-sm font-medium text-red-300">Indexer query failed</p>
        <p className="text-xs text-red-400/70 break-all max-w-[260px]">{message}</p>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={onRetry}
        className="border-red-900/50 text-red-300 hover:text-red-200 hover:bg-red-950/30 hover:border-red-800"
      >
        <RefreshCw className="h-3 w-3 mr-2" />
        Retry Query
      </Button>
    </div>
  );
}

function EmptyState({ tokenId }: { tokenId: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-10 space-y-4">
      <div className="rounded-full bg-slate-900/60 p-3 border border-slate-800">
        <Database className="h-6 w-6 text-slate-500" />
      </div>
      <div className="text-center space-y-1">
        <p className="text-sm font-medium text-slate-400">No metadata found</p>
        <p className="text-xs text-slate-500">Token #{tokenId} has no indexed sidecar data yet</p>
      </div>
      <div className="rounded border border-slate-800 bg-slate-900/30 p-3 w-full">
        <p className="text-[10px] uppercase tracking-widest text-slate-600 mb-1">Contract</p>
        <p className="font-mono text-[10px] text-slate-500 break-all">{ENVIO_CONTRACT.toLowerCase()}</p>
      </div>
    </div>
  );
}

export const SidecarDrawer = ({
  open,
  onOpenChange,
  tokenId,
  name,
  chain = "Base",
}: SidecarDrawerProps) => {
  const [rows, setRows] = useState<MetadataRow[] | null>(null);
  const [attests, setAttests] = useState<AttestationRec[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attemptCount, setAttemptCount] = useState(0);
  const [fromCache, setFromCache] = useState(false);
  const [cacheAge, setCacheAge] = useState<number | null>(null);
  const [rawOpen, setRawOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(RAW_OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });

  // Persist raw-metadata disclosure state across sessions.
  useEffect(() => {
    try {
      localStorage.setItem(RAW_OPEN_KEY, rawOpen ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [rawOpen]);

  // Remember most recently opened token + chain.
  useEffect(() => {
    if (open && tokenId) writeLast(chain, tokenId, name);
  }, [open, tokenId, chain, name]);

  // Cross-tab sync: when another tab updates the cache for this token,
  // mirror the new rows into this drawer so HUDs stay consistent.
  useEffect(() => {
    if (!open || !tokenId) return;
    const myKey = cacheKey(chain, tokenId);

    const onStorage = (e: StorageEvent) => {
      if (e.storageArea && e.storageArea !== localStorage) return;

      // HUD payload changed in another tab for the same token.
      if (e.key === myKey && e.newValue) {
        try {
          const next = JSON.parse(e.newValue) as CachedHud;
          setRows(next.rows);
          setFromCache(true);
          setCacheAge(Date.now() - next.fetchedAt);
          setError(null);
          setLoading(false);
        } catch {
          /* ignore malformed payload */
        }
      }

      // Raw-disclosure toggle changed elsewhere.
      if (e.key === RAW_OPEN_KEY && e.newValue !== null) {
        setRawOpen(e.newValue === "1");
      }
    };

    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [open, tokenId, chain]);


  // Hydrate from cache instantly, then refresh in background.
  const hydratedKey = useRef<string>("");
  useEffect(() => {
    if (!open || !tokenId) return;
    const key = `${chain}:${tokenId}:${attemptCount}`;
    if (hydratedKey.current === key) return;
    hydratedKey.current = key;

    let cancelled = false;
    const cached = readCache(chain, tokenId);

    if (cached && attemptCount === 0) {
      setRows(cached.rows);
      setFromCache(true);
      setCacheAge(Date.now() - cached.fetchedAt);
      setError(null);
      setLoading(false);
    } else {
      setRows(null);
      setFromCache(false);
      setCacheAge(null);
      setLoading(true);
      setError(null);
    }

    // Always refresh in the background so cached HUD updates.
    const refreshing = !!cached && attemptCount === 0;
    if (refreshing) setLoading(true);

    fetchSidecarMetadata(tokenId)
      .then((data) => {
        if (cancelled) return;
        const fresh = data.Metadata ?? [];
        setRows(fresh);
        setFromCache(false);
        setCacheAge(0);
        setError(null);
        writeCache(chain, tokenId, {
          rows: fresh,
          fetchedAt: Date.now(),
          name,
          chain,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        // Keep cached rows visible on failure if we have them.
        setError(err?.message || "Failed to fetch Envio metadata");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, tokenId, chain, name, attemptCount]);

  const handleRetry = () => setAttemptCount((c) => c + 1);

  const findValue = (k: string) => rows?.find((r) => r.key === k)?.value;
  const vaultId = findValue("cdr[vault_id]");

  const subjectId = `eip155:${CHAIN_IDS[chain] ?? 8453}/erc721:${ENVIO_CONTRACT.toLowerCase()}:${tokenId}`;

  // Attestations for this NFT — fetched alongside the metadata HUD.
  useEffect(() => {
    if (!open || !tokenId) return;
    let cancelled = false;
    setAttests(null);
    fetch(`${ATTEST_API}?subject=${encodeURIComponent(subjectId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setAttests((d?.records as AttestationRec[]) ?? []);
      })
      .catch(() => {
        if (!cancelled) setAttests([]);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tokenId, chain, attemptCount]);

  const agentSlug = (() => {
    const raw = (name || "").trim().toLowerCase();
    // Convert "Name #123" -> "name.123", preserve existing dots like "chonk.676"
    const hashMatch = raw.match(/^(.+?)\s*#(\d+)\s*$/);
    if (hashMatch) {
      const base = hashMatch[1].trim().replace(/\s+/g, "");
      return `${base}.${hashMatch[2]}`;
    }
    return raw.replace(/\s+/g, "");
  })();

  const iframeUrl = agentSlug
    ? `https://ghostagent.ninja/embed/agent/${agentSlug}`
    : null;
  const hasRows = !!rows;
  const hasData = !!rows && rows.length > 0;

  const statusLabel = loading
    ? fromCache
      ? "Refreshing…"
      : "Syncing…"
    : error
    ? hasData
      ? "Stale · Query Failed"
      : "Query Failed"
    : hasData
    ? fromCache
      ? "Cached"
      : "Live"
    : rows
    ? "No Data"
    : "Idle";

  const statusDot = loading
    ? "bg-amber-500 animate-pulse"
    : error
    ? "bg-red-500"
    : hasData
    ? fromCache
      ? "bg-sky-500"
      : "bg-emerald-500"
    : "bg-slate-600";

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-[100vw] md:max-w-[1100px] p-0 bg-slate-950 border-slate-900 text-slate-100"
      >
        <SheetHeader className="flex flex-row items-center justify-between px-4 py-3 border-b border-slate-900">
          <SheetTitle className="text-slate-100 text-sm font-mono flex items-center gap-2">
            <Radio className="h-3.5 w-3.5 text-emerald-500" />
            Sidecar Inspector · {name} · #{tokenId}
            <span className="ml-1 rounded border border-slate-800 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-slate-400">
              {chain}
            </span>
          </SheetTitle>
        </SheetHeader>

        <div className="flex flex-col md:flex-row h-[calc(100vh-3.25rem)]">
          {/* Left: Agent iframe */}
          <div className="flex-1 bg-black border-r border-slate-900 min-h-[40vh] md:min-h-0 overflow-hidden">
            {iframeUrl ? (
              <iframe
                src={iframeUrl}
                title={`${name} ${tokenId}`}
                className="block border-0"
                style={{
                  width: "calc(100% / 1.3)",
                  height: "calc(100% / 1.3)",
                  transform: "scale(1.3)",
                  transformOrigin: "top left",
                }}
                allow="clipboard-read; clipboard-write; web3"
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-slate-500 text-xs">
                No agent name available
              </div>
            )}
          </div>

          {/* Right: On-Chain HUD */}
          <aside className="w-full md:w-[320px] shrink-0 bg-slate-950 p-4 space-y-4 overflow-y-auto">
            {/* HUD Header */}
            <div>
              <p className="text-[10px] uppercase tracking-widest text-slate-500 mb-1">
                On-Chain Sidecar HUD
              </p>
              <p className="text-xs text-slate-400">
                Envio indexer · live metadata verification
              </p>
            </div>

            {/* Status Divider */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className={`h-1.5 w-1.5 rounded-full ${statusDot}`} />
                <span className="text-[10px] uppercase tracking-wider text-slate-500">
                  {statusLabel}
                </span>
              </div>
              {fromCache && cacheAge !== null && (
                <span className="text-[10px] text-slate-600 font-mono">
                  age {Math.max(0, Math.round(cacheAge / 1000))}s
                </span>
              )}
            </div>

            {/* Content States */}
            {loading && !hasData && <LoadingState />}

            {!loading && error && !hasData && (
              <ErrorState message={error} onRetry={handleRetry} />
            )}

             {!loading && !error && hasRows && (
              <>
                 {!hasData && <EmptyState tokenId={tokenId} />}

                {error && (
                  <div className="rounded border border-red-900/50 bg-red-950/20 p-2 flex items-center justify-between gap-2">
                    <span className="text-[10px] text-red-300">
                      Showing cached data — refresh failed
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleRetry}
                      className="h-6 px-2 text-red-300 hover:text-red-200 hover:bg-red-950/40"
                    >
                      <RefreshCw className="h-3 w-3" />
                    </Button>
                  </div>
                )}

                <div className="rounded border border-indigo-900/60 bg-indigo-950/20 p-3 space-y-2">
                  <p className="text-[10px] uppercase tracking-widest text-indigo-400/80">
                    Attestations · IP Portal
                  </p>
                  {attests === null ? (
                    <p className="font-mono text-xs text-indigo-300/60">checking…</p>
                  ) : attests.length === 0 ? (
                    <p className="font-mono text-xs text-indigo-700">No Attestations Recorded</p>
                  ) : (
                    <div className="space-y-2">
                      {attests.map((a) => (
                        <div key={a.document.contentHash} className="font-mono text-[11px] space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-indigo-200">{a.document.kind}</span>
                            {a.anchored ? (
                              <a
                                href={`https://basescan.org/tx/${a.anchorTx}`}
                                target="_blank"
                                rel="noreferrer"
                                className="text-emerald-400 hover:text-emerald-300 shrink-0"
                              >
                                anchored ↗
                              </a>
                            ) : (
                              <span className="text-slate-600 shrink-0">unanchored</span>
                            )}
                          </div>
                          {a.document.ref && (
                            <div className="text-indigo-300/60 break-all">{a.document.ref}</div>
                          )}
                          <div className="text-slate-600">
                            {new Date(a.document.timestamp * 1000).toISOString().slice(0, 10)}
                            {" · "}
                            {a.document.attester.slice(0, 6)}…{a.document.attester.slice(-4)}
                            {a.ipfsCid && (
                              <>
                                {" · "}
                                <a
                                  href={`https://ipfs.io/ipfs/${a.ipfsCid.replace(/^ipfs:\/\//, "")}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-indigo-400/70 hover:text-indigo-300"
                                >
                                  ipfs ↗
                                </a>
                              </>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <p>
                    <a
                      href={`https://ghostagent.ninja/attest?kind=statement&subject=${encodeURIComponent(subjectId)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-[10px] text-indigo-400/70 hover:text-indigo-300"
                    >
                      + new attestation ↗
                    </a>
                  </p>
                </div>

                <div className="rounded border border-emerald-900/60 bg-emerald-950/20 p-3">
                  <p className="text-[10px] uppercase tracking-widest text-emerald-500/80 mb-1">
                    Confidential Data Rail Vault UUID
                  </p>
                  <p className="font-mono text-xs text-emerald-300 break-all">
                    {vaultId ?? <span className="text-emerald-700">No Vault Provisioned</span>}
                  </p>
                </div>

                <details
                  className="text-xs text-slate-400"
                  open={rawOpen}
                  onToggle={(e) => setRawOpen((e.currentTarget as HTMLDetailsElement).open)}
                >
                  <summary className="cursor-pointer text-slate-500 hover:text-slate-300">
                     Raw metadata ({rows!.length})
                  </summary>
                  <div className="mt-2 space-y-1 font-mono">
                    {rows!.map((r, i) => (
                      <div key={i} className="border-b border-slate-900 pb-1">
                        <div className="text-slate-500">{r.key}</div>
                        <div className="text-slate-300 break-all">{r.value}</div>
                      </div>
                    ))}
                  </div>
                </details>
              </>
            )}

            <div className="pt-2 text-[10px] text-slate-600 font-mono break-all">
              contract: {ENVIO_CONTRACT.toLowerCase()}
            </div>
          </aside>
        </div>
      </SheetContent>
    </Sheet>
  );
};
