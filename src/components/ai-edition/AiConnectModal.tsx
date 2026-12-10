// "Connect AI": how the user's own AI app (Claude Code, Codex, Claude Desktop) gets the editor's
// tools. The app has no AI inside: it hands over a folder that points at its MCP server, as
// Borumi's AI Workspace does, and says whether Claude is signed in on this Mac.

import { Check, Copy, FolderOpen, Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useScopedT } from "@/contexts/I18nContext";
import { ModalShell } from "./Modals";
import styles from "./NewEditorShell.module.css";

type ClaudeStatus = Awaited<ReturnType<typeof window.electronAPI.claudeStatus>>;
type WorkspaceStatus = Awaited<ReturnType<typeof window.electronAPI.aiWorkspaceStatus>>;

const INSTALL_URL = "https://claude.com/product/claude-code";

function Dot({ on }: { on: boolean }) {
	return (
		<span
			aria-hidden
			style={{
				display: "inline-block",
				width: 8,
				height: 8,
				borderRadius: 4,
				marginRight: 8,
				background: on ? "var(--success, #3fb950)" : "var(--muted)",
			}}
		/>
	);
}

const row = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 };
const section = { display: "flex", flexDirection: "column" as const, gap: 8, marginBottom: 20 };
const code = {
	flex: 1,
	minWidth: 0,
	padding: "8px 10px",
	borderRadius: 8,
	background: "var(--surface-hi, rgba(127,127,127,0.12))",
	font: "400 12px/1.4 var(--font-mono, monospace)",
	overflowX: "auto" as const,
	whiteSpace: "nowrap" as const,
};

export function AiConnectModal({ open, onClose }: { open: boolean; onClose: () => void }) {
	const t = useScopedT("editor");
	const [claude, setClaude] = useState<ClaudeStatus | null>(null);
	const [workspace, setWorkspace] = useState<WorkspaceStatus | null>(null);
	const [writing, setWriting] = useState(false);
	const [copied, setCopied] = useState(false);

	const refresh = useCallback(async () => {
		const [claudeNow, workspaceNow] = await Promise.all([
			window.electronAPI.claudeStatus?.() ?? null,
			window.electronAPI.aiWorkspaceStatus?.() ?? null,
		]);
		setClaude(claudeNow);
		setWorkspace(workspaceNow);
	}, []);

	// Asked again when the window comes back, so a sign-in in the browser shows with no reopen.
	useEffect(() => {
		if (!open) return;
		void refresh();
		window.addEventListener("focus", refresh);
		return () => window.removeEventListener("focus", refresh);
	}, [open, refresh]);

	const writeWorkspace = async () => {
		setWriting(true);
		try {
			const result = await window.electronAPI.aiWorkspaceWrite();
			if (result.kept.length > 0) {
				toast.message(t("aiConnect.keptFiles", { files: result.kept.join(", ") }));
			}
			await refresh();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : String(error));
		} finally {
			setWriting(false);
		}
	};

	const copyCommand = async () => {
		if (!workspace) return;
		try {
			await navigator.clipboard.writeText(workspace.claudeCommand);
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		} catch {
			toast.error(t("mcpServer.copyFailed"));
		}
	};

	const claudeLine = !claude
		? "…"
		: !claude.installed
			? t("aiConnect.claudeMissing")
			: claude.signedIn
				? t("aiConnect.claudeSignedIn", { plan: claude.plan ?? "Claude" })
				: t("aiConnect.claudeSignedOut");

	const workspaceLine = !workspace
		? "…"
		: !workspace.exists
			? t("aiConnect.workspaceMissing")
			: workspace.current
				? t("aiConnect.workspaceReady")
				: t("aiConnect.workspaceStale");

	return (
		<ModalShell
			open={open}
			onClose={onClose}
			title={t("aiConnect.title")}
			subtitle={t("aiConnect.subtitle")}
		>
			<div style={section}>
				<span className={styles.groupLabel} style={{ margin: 0 }}>
					{t("aiConnect.claudeLabel")}
				</span>
				<div style={row}>
					<span style={{ display: "inline-flex", alignItems: "center" }}>
						<Dot on={claude?.signedIn === true} />
						{claudeLine}
					</span>
					{claude && !claude.signedIn ? (
						<button
							type="button"
							className={`${styles.btn} ${styles.btnSecondary}`}
							onClick={() =>
								claude.installed
									? void window.electronAPI.claudeSignIn()
									: void window.electronAPI.openExternalUrl(INSTALL_URL)
							}
						>
							{claude.installed ? t("aiConnect.signIn") : t("aiConnect.install")}
						</button>
					) : null}
				</div>
			</div>

			<div style={section}>
				<span className={styles.groupLabel} style={{ margin: 0 }}>
					{t("aiConnect.workspaceLabel")}
				</span>
				<p className={styles.hint}>{t("aiConnect.workspaceHint")}</p>
				<div style={row}>
					<span style={{ display: "inline-flex", alignItems: "center" }}>
						<Dot on={workspace?.current === true} />
						{workspaceLine}
					</span>
					<span style={{ display: "inline-flex", gap: 8 }}>
						{workspace?.exists ? (
							<button
								type="button"
								className={`${styles.btn} ${styles.btnSecondary}`}
								onClick={() => void window.electronAPI.aiWorkspaceOpen()}
							>
								<FolderOpen size={14} />
								{t("aiConnect.openFolder")}
							</button>
						) : null}
						{workspace && !workspace.current ? (
							<button
								type="button"
								className={`${styles.btn} ${styles.btnPrimary}`}
								disabled={writing}
								onClick={() => void writeWorkspace()}
							>
								{writing ? <Loader2 size={14} className="animate-spin" /> : null}
								{workspace.exists ? t("aiConnect.update") : t("aiConnect.create")}
							</button>
						) : null}
					</span>
				</div>
				{workspace?.exists ? (
					<>
						<p className={styles.hint}>
							{t("aiConnect.claudeCodeHint", { server: workspace.server })}
						</p>
						<div style={{ ...row, gap: 8 }}>
							<code style={code}>{workspace.claudeCommand}</code>
							<button
								type="button"
								className={`${styles.btn} ${styles.btnSecondary}`}
								onClick={() => void copyCommand()}
								aria-label={t("mcpServer.copy")}
							>
								{copied ? <Check size={14} /> : <Copy size={14} />}
								{copied ? t("mcpServer.copied") : t("mcpServer.copy")}
							</button>
						</div>
						<p className={styles.hint}>
							{t("aiConnect.otherAppsHint", { server: workspace.server })}
						</p>
					</>
				) : null}
			</div>

			<div style={{ ...section, marginBottom: 0 }}>
				<span className={styles.groupLabel} style={{ margin: 0 }}>
					{t("aiConnect.activityLabel")}
				</span>
				<span style={{ display: "inline-flex", alignItems: "center" }}>
					<Dot on={workspace?.lastConnectedAt != null} />
					{workspace?.lastConnectedAt != null
						? t("aiConnect.lastConnected", {
								time: new Date(workspace.lastConnectedAt).toLocaleTimeString(),
							})
						: t("aiConnect.notConnected")}
				</span>
				<p className={styles.hint}>{t("aiConnect.editsHint")}</p>
			</div>
		</ModalShell>
	);
}
