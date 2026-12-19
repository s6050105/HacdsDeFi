package com.hacds.defi.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.hacds.defi.AppViewModel
import com.hacds.defi.ui.components.AddressLine
import com.hacds.defi.ui.components.CopyPill
import com.hacds.defi.ui.components.Notice
import com.hacds.defi.ui.theme.Blue
import com.hacds.defi.ui.theme.Gold
import com.hacds.defi.ui.theme.Green
import com.hacds.defi.ui.tr
import org.json.JSONObject

/**
 * 交易记录页（2026-12-19：对齐 PC 钱包「交易记录」）。
 *
 * 顶部分段：全部 / 池交易 / HACD；列表为表格（对手方 / 类型徽标 / 金额 / 时间）；
 * 点一行弹详情（区块链浏览器风格，地址/哈希可一键复制）。
 */
@Composable
fun TxHistoryScreen(vm: AppViewModel, publicScope: Boolean = false) {
    val txs by vm.txHistory.collectAsState()
    val loading by vm.txLoading.collectAsState()
    val session by vm.session.collectAsState()
    var scope by remember { mutableStateOf("all") }
    var detail by remember { mutableStateOf<JSONObject?>(null) }

    LaunchedEffect(scope, session.address) {
        vm.loadTxHistory(scope, mine = !publicScope)
    }

    Column(Modifier.fillMaxSize().padding(12.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            listOf("all" to tr("history_all"), "swap" to tr("tx_poolTitle"), "hacd" to tr("tx_hacdTitle"))
                .forEach { (k, label) ->
                    FilterChip(
                        selected = scope == k,
                        onClick = { scope = k },
                        label = { Text(label, style = MaterialTheme.typography.labelSmall, maxLines = 1) },
                    )
                }
        }
        Spacer(Modifier.height(6.dp))
        if (session.address == null && !publicScope) {
            Notice(tr("home_needUnlock"))
            return@Column
        }
        if (loading && txs.isEmpty()) {
            Text(tr("ov_loading"), style = MaterialTheme.typography.bodySmall)
            return@Column
        }
        if (txs.isEmpty()) {
            Text(tr("tx_empty"), style = MaterialTheme.typography.bodySmall)
            return@Column
        }
        // 表头
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp)) {
            Text(tr("tx_hPeer"), Modifier.weight(1f), style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(tr("tx_hAmount"), Modifier.weight(1f), style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = androidx.compose.ui.text.style.TextAlign.End)
            Text(tr("tx_hTime"), Modifier.weight(0.6f), style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = androidx.compose.ui.text.style.TextAlign.End)
        }
        LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            items(txs.size) { i ->
                val r = txs[i]
                TxRow(r) { detail = r }
            }
        }
    }

    detail?.let { r ->
        TxDetailDialog(r) { detail = null }
    }
}

@Composable
private fun TxRow(r: JSONObject, onClick: () -> Unit) {
    val kind = r.optString("kind", "")
    val (label, cls) = txKindLabel(kind)
    val peer = r.optString("counterparty").ifBlank { r.optString("actor") }
    val names = r.optJSONArray("names")?.let { a ->
        (0 until a.length()).joinToString(",") { a.optString(it) }
    } ?: ""
    Row(
        Modifier.fillMaxWidth().clickable { onClick() }.padding(vertical = 6.dp, horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            if (peer.isNotBlank()) {
                Text(shortAddr(peer), style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            } else {
                Text(names.ifBlank { "—" }, style = MaterialTheme.typography.bodySmall, maxLines = 1)
            }
            TxnBadge(label, cls)
        }
        Text(
            txAmountText(r),
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            modifier = Modifier.weight(1f).padding(start = 6.dp),
            textAlign = androidx.compose.ui.text.style.TextAlign.End,
            maxLines = 2,
        )
        Text(
            txTimeText(r),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(0.6f).padding(start = 6.dp),
            textAlign = androidx.compose.ui.text.style.TextAlign.End,
            maxLines = 1,
        )
    }
}

@Composable
private fun TxnBadge(label: String, cls: String) {
    val c = when (cls) { "in" -> Green; "out" -> Color(0xFFF5A524); else -> Blue }
    Box(
        Modifier.padding(top = 3.dp).background(c.copy(alpha = 0.15f), RoundedCornerShape(999.dp))
            .padding(horizontal = 7.dp, vertical = 2.dp),
    ) {
        Text(label, style = MaterialTheme.typography.labelSmall, color = c, maxLines = 1)
    }
}

@Composable
private fun TxDetailDialog(r: JSONObject, onDismiss: () -> Unit) {
    val kind = r.optString("kind", "")
    val (label, cls) = txKindLabel(kind)
    val hash = r.optString("hash", "")
    val fn = r.optString("fn", "")
    val peer = r.optString("counterparty", "")
    val actor = r.optString("actor", "")
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = { TextButton(onClick = onDismiss) { Text(tr("btn_close")) } },
        title = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(label, fontWeight = FontWeight.Bold)
                Spacer(Modifier.width(8.dp))
                TxnBadge(label, cls)
            }
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                val amt = txAmountText(r)
                if (amt.isNotBlank()) {
                    Text(amt, style = MaterialTheme.typography.bodyMedium.copy(
                        fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold))
                }
                if (fn.isNotBlank()) DetailRow(tr("tx_detailFn"), fn, copyable = true)
                val names = r.optJSONArray("names")?.let { a ->
                    (0 until a.length()).joinToString(", ") { a.optString(it) }
                } ?: ""
                if (names.isNotBlank()) DetailRow(tr("tx_detailNames"), names)
                if (peer.isNotBlank()) {
                    DetailRow(tr("tx_detailCounter"), peer, copyable = true)
                }
                if (actor.isNotBlank() && actor != peer) {
                    DetailRow(tr("tx_detailActor"), actor, copyable = true)
                }
                val h = r.optLong("height", 0L)
                if (h > 0) DetailRow(tr("tx_detailHeight"), h.toString())
                val ts = r.optLong("ts", 0L)
                if (ts > 0) DetailRow(tr("tx_detailTime"), txFullTime(ts))
                if (hash.isNotBlank()) DetailRow(tr("tx_detailHash"), hash, copyable = true)
            }
        },
    )
}

@Composable
private fun DetailRow(k: String, v: String, copyable: Boolean = false) {
    Column {
        Text(k, style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (copyable) {
            AddressLine(v, maxLines = 3)
        } else {
            Text(v, style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                maxLines = 4, overflow = TextOverflow.Ellipsis)
        }
    }
}

/* ---------- 共用文案与格式化（与 PC 钱包 TX_META 对齐） ---------- */

/** kind → (中文短标签, 徽标色类 in/out/swap)。 */
fun txKindLabel(kind: String): Pair<String, String> = when (kind) {
    "hac-in" -> tr("tx_hacIn") to "out"
    "hac-out" -> tr("tx_hacOut") to "in"
    "hac-recv" -> tr("tx_hacRecv") to "in"
    "hac-send" -> tr("tx_hacSend") to "out"
    "ds-in" -> tr("tx_dsIn") to "in"
    "ds-out" -> tr("tx_dsOut") to "out"
    "share-in" -> tr("tx_shareIn") to "in"
    "share-out" -> tr("tx_shareOut") to "out"
    "swap" -> tr("tx_swap") to "swap"
    "swap-buy" -> tr("tx_swapBuy") to "swap"
    "swap-sell" -> tr("tx_swapSell") to "swap"
    "lp-add" -> tr("tx_lpAdd") to "out"
    "lp-remove" -> tr("tx_lpRemove") to "in"
    "lp-claim" -> tr("tx_lpClaim") to "in"
    "hacd-in" -> tr("tx_hacdIn") to "out"
    "hacd-out" -> tr("tx_hacdOut") to "in"
    "hacd-recv" -> tr("tx_hacdRecv") to "in"
    "hacd-send" -> tr("tx_hacdSend") to "out"
    "loan" -> tr("tx_loan") to "in"
    "repay" -> tr("tx_repay") to "out"
    "claim" -> tr("tx_claim_tx") to "in"
    "contract-call" -> tr("tx_other") to "swap"
    else -> tr("tx_other") to ""
}

private fun shortAddr(a: String): String =
    if (a.length > 16) a.take(8) + "…" + a.takeLast(6) else a

fun txTimeText(r: JSONObject): String {
    val ts = r.optLong("ts", 0L)
    if (ts <= 0) return ""
    val d = java.util.Date(ts * 1000)
    val p = java.text.SimpleDateFormat("MM-dd HH:mm", java.util.Locale.US)
    return p.format(d)
}

private fun txFullTime(ts: Long): String =
    java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.US).format(java.util.Date(ts * 1000))

/**
 * 金额文案（与网页端 fmtAmount 一致）：
 *   - hacds = 原值（decimal 0）
 *   - HAC：is_zhu=1 时 ÷1e8
 *   - HACD：N HACD
 */
fun txAmountText(r: JSONObject): String {
    val amount = r.optString("amount", "")
    val unit = r.optString("unit", "")
    val amountOut = r.optString("amount_out", "")
    val unitOut = r.optString("unit_out", "")
    val isZhu = r.optInt("is_zhu", 0) == 1
    fun one(v: String, u: String): String {
        if (v.isBlank()) return ""
        return when (u) {
            "hacds" -> "$v hacds"
            "HAC" -> {
                if (isZhu) {
                    val zhu = v.toBigIntegerOrNull() ?: return "$v HAC"
                    val whole = zhu.divide(java.math.BigInteger.valueOf(100_000_000L))
                    val frac = zhu.remainder(java.math.BigInteger.valueOf(100_000_000L))
                        .toString().padStart(8, '0').trimEnd('0')
                    (if (frac.isEmpty()) whole.toString() else whole.toString() + "." + frac) + " HAC"
                } else "$v HAC"
            }
            "HACD" -> "$v HACD"
            else -> if (u.isNotBlank()) "$v $u" else v
        }
    }
    val a = one(amount, unit)
    val b = one(amountOut, unitOut)
    return when {
        a.isNotBlank() && b.isNotBlank() -> "$a → $b"
        a.isNotBlank() -> a
        b.isNotBlank() -> b
        else -> ""
    }
}
