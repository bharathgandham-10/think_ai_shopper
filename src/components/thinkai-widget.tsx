import { useEffect, useRef, useState } from "react";
import { MessageCircle, X, Send, Sparkles } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { getProductImage, formatPrice, type Product } from "@/lib/products";
import { toast } from "sonner";

type ChatMsg = {
  role: "user" | "assistant";
  content: string;
  products?: Product[];
};

const SUGGESTED = [
  "Recommend a fit for a summer party",
  "What's your return policy?",
  "Tell me about sizing",
];

const CHAT_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/thinkai`;

export function ThinkAiWidget() {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMsg[]>([
    {
      role: "assistant",
      content:
        "Yo 👋 I'm **ThinkAi** — your style concierge. Ask me about fits, sizing, returns, or just say what vibe you're going for.",
    },
  ]);
  const [loading, setLoading] = useState(false);
  const [catalog, setCatalog] = useState<Product[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    supabase
      .from("products")
      .select("*")
      .then(({ data }) => setCatalog((data as unknown as Product[]) ?? []));
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, loading]);

  const send = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || loading) return;
    if (trimmed.length > 2000) {
      toast.error("Message too long (max 2000 chars).");
      return;
    }
    setInput("");
    const userMsg: ChatMsg = { role: "user", content: trimmed };
    setMessages((p) => [...p, userMsg]);
    setLoading(true);

    let assistant = "";
    let toolCallSlugs: string[] | null = null;
    let toolReason = "";
    const toolBuf: Record<number, { name: string; args: string }> = {};

    const upsertAssistant = (chunk: string, products?: Product[]) => {
      assistant += chunk;
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === "assistant" && last !== userMsg && prev.length > 1 && prev.indexOf(last) > prev.indexOf(userMsg)) {
          return prev.map((m, i) =>
            i === prev.length - 1 ? { ...m, content: assistant, products: products ?? m.products } : m,
          );
        }
        return [...prev, { role: "assistant", content: assistant, products }];
      });
    };

    try {
      const apiMessages = [...messages, userMsg].map((m) => ({
        role: m.role,
        content: m.content,
      }));

      const resp = await fetch(CHAT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}`,
        },
        body: JSON.stringify({ messages: apiMessages, productCatalog: catalog }),
      });

      if (!resp.ok || !resp.body) {
        if (resp.status === 429) {
          toast.error("Rate limit hit. Hold up a sec and retry.");
        } else if (resp.status === 402) {
          toast.error("Out of AI credits. Add funds in Cloud settings.");
        } else {
          toast.error("ThinkAi couldn't reply. Try again.");
        }
        setLoading(false);
        return;
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let done = false;

      while (!done) {
        const { done: d, value } = await reader.read();
        if (d) break;
        buf += decoder.decode(value, { stream: true });

        let nl: number;
        while ((nl = buf.indexOf("\n")) !== -1) {
          let line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          if (!line.startsWith("data: ")) continue;
          const json = line.slice(6).trim();
          if (json === "[DONE]") {
            done = true;
            break;
          }
          try {
            const parsed = JSON.parse(json);
            const delta = parsed.choices?.[0]?.delta;
            if (delta?.content) upsertAssistant(delta.content);
            if (delta?.tool_calls) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0;
                if (!toolBuf[idx]) toolBuf[idx] = { name: "", args: "" };
                if (tc.function?.name) toolBuf[idx].name = tc.function.name;
                if (tc.function?.arguments) toolBuf[idx].args += tc.function.arguments;
              }
            }
          } catch {
            buf = line + "\n" + buf;
            break;
          }
        }
      }

      // Resolve tool calls
      for (const k of Object.keys(toolBuf)) {
        const tc = toolBuf[Number(k)];
        if (tc.name === "recommend_products") {
          try {
            const args = JSON.parse(tc.args);
            toolCallSlugs = args.slugs;
            toolReason = args.reason;
          } catch {/* ignore */}
        }
        if (tc.name === "lookup_order") {
          try {
            const args = JSON.parse(tc.args);
            const id: string = args.order_id;
            const { data: orders } = await supabase
              .from("orders")
              .select("id, status, total_cents, created_at")
              .ilike("id", `${id.toLowerCase()}%`)
              .limit(1);
            const o = orders?.[0];
            if (o) {
              upsertAssistant(
                `\n\n📦 Order **${o.id.slice(0, 8)}** — status: **${o.status}**, total ${formatPrice(o.total_cents)}, placed ${new Date(o.created_at).toLocaleDateString()}.`,
              );
            } else {
              upsertAssistant(`\n\nI couldn't find an order matching **${id}** in your account.`);
            }
          } catch {/* ignore */}
        }
      }

      if (toolCallSlugs && toolCallSlugs.length > 0) {
        const recs = catalog.filter((p) => toolCallSlugs!.includes(p.slug));
        if (recs.length > 0) {
          if (!assistant.trim()) upsertAssistant(toolReason || "Here's what I'd pick for you:");
          setMessages((prev) =>
            prev.map((m, i) =>
              i === prev.length - 1 && m.role === "assistant" ? { ...m, products: recs } : m,
            ),
          );
        }
      }
    } catch (e) {
      console.error(e);
      toast.error("Network hiccup. Retry?");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <button
        onClick={() => setOpen((o) => !o)}
        className="fixed bottom-4 right-4 z-50 flex h-14 w-14 items-center justify-center rounded-full bg-neon text-ink shadow-lg ring-2 ring-ink animate-pulse-glow hover:scale-105 transition"
        aria-label="Open ThinkAi chat"
      >
        {open ? <X className="h-6 w-6" /> : <MessageCircle className="h-6 w-6" />}
      </button>

      {open && (
        <div className="fixed bottom-20 right-2 left-2 sm:left-auto sm:right-4 z-50 flex h-[70vh] max-h-[600px] w-auto sm:w-[380px] flex-col overflow-hidden rounded-2xl border-2 border-ink bg-bone shadow-2xl">
          <div className="flex items-center gap-2 border-b-2 border-ink bg-ink px-4 py-3 text-bone">
            <Sparkles className="h-5 w-5 text-neon" />
            <div className="flex-1">
              <div className="font-display text-base">ThinkAi</div>
              <div className="text-[10px] uppercase tracking-wider text-bone/60">
                Your style concierge
              </div>
            </div>
            <span className="flex h-2 w-2 rounded-full bg-neon" />
          </div>

          <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-3">
            {messages.map((m, i) => (
              <div
                key={i}
                className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${
                    m.role === "user"
                      ? "bg-ink text-bone rounded-br-sm"
                      : "bg-card border-2 border-ink rounded-bl-sm"
                  }`}
                >
                  <div className="chat-md">
                    <ReactMarkdown>{m.content}</ReactMarkdown>
                  </div>
                  {m.products && m.products.length > 0 && (
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      {m.products.map((p) => (
                        <Link
                          key={p.id}
                          to="/product/$id"
                          params={{ id: p.id }}
                          onClick={() => setOpen(false)}
                          className="block overflow-hidden rounded-lg border-2 border-ink bg-bone hover:scale-[1.02] transition"
                        >
                          <img
                            src={getProductImage(p.image_url)}
                            alt={p.name}
                            className="aspect-square w-full object-cover"
                            loading="lazy"
                          />
                          <div className="p-1.5">
                            <div className="line-clamp-1 text-[11px] font-bold uppercase">{p.name}</div>
                            <div className="text-[11px]">{formatPrice(p.price_cents)}</div>
                          </div>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {loading && (
              <div className="flex justify-start">
                <div className="rounded-2xl border-2 border-ink bg-card px-3 py-2 text-sm">
                  <span className="inline-flex gap-1">
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink" />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink [animation-delay:120ms]" />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink [animation-delay:240ms]" />
                  </span>
                </div>
              </div>
            )}
          </div>

          {messages.length <= 1 && (
            <div className="flex flex-wrap gap-1.5 border-t border-ink/10 bg-bone px-3 pt-2">
              {SUGGESTED.map((s) => (
                <button
                  key={s}
                  onClick={() => send(s)}
                  className="rounded-full border border-ink/30 bg-card px-2.5 py-1 text-[11px] hover:bg-neon"
                >
                  {s}
                </button>
              ))}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
            className="flex items-center gap-2 border-t-2 border-ink bg-bone p-2"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask ThinkAi…"
              maxLength={2000}
              className="flex-1 rounded-md border-2 border-ink bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-magenta"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              className="flex h-9 w-9 items-center justify-center rounded-md bg-neon text-ink ring-2 ring-ink disabled:opacity-50"
              aria-label="Send"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      )}
    </>
  );
}
