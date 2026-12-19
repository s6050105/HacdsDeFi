package com.hacds.defi.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.hacds.defi.AppViewModel
import com.hacds.defi.ui.components.Notice
import com.hacds.defi.ui.components.Section
import com.hacds.defi.ui.theme.Blue
import com.hacds.defi.ui.theme.Gold
import com.hacds.defi.ui.theme.Green
import com.hacds.defi.ui.tr

/**
 * 概览页（2026-12-19：对齐 PC 钱包「首页」）。
 *
 * 已解锁 → 6 项个人 KPI（HAC / 待领取 hacds / 已持有 hacds / 合约内 HAC 积分 / HACD / 合约池 HACD）
 * 未解锁 → 6 项公开指标（池价 / 流通量 / 池 HAC / 池 hacds / LP 总量 / 合约池 HACD）
 * 下方：快捷入口（兑换 / 赎回 / 转账 / 借贷）+ 最近活动（点「交易记录」看全部）。
 */
@Composable
fun OverviewScreen(vm: AppViewModel, onGo: (String) -> Unit) {
    val assets by vm.assets.collectAsState()
    val proto by vm.protocol.collectAsState()
    val session by vm.session.collectAsState()
    val txs by vm.txHistory.collectAsState()
    val poolHacd by vm.poolHacdCount.collectAsState()

    androidx.compose.runtime.LaunchedEffect(Unit) { if (poolHacd == null) vm.refreshPoolHacdCount() }
    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (session.address == null) {
            item {
                Notice(tr("home_needUnlock"))
            }
        }
        item {
            // KPI 网格：3 列 × 2 行
            val a = assets
            val p = proto
            val unlocked = session.address != null
            val cells: List<Pair<String, String>> = if (unlocked) {
                listOf(
                    "HAC" to (a?.let { formatHac(it.hac) } ?: "—"),
                    tr("ov_due") to (a?.due ?: "—"),
                    tr("ov_onchain") to (a?.hacdsOnchain ?: "—"),
                    tr("ov_hacPoints") to (a?.hacPoints ?: "—"),
                    "HACD" to (a?.diamondCount?.toString() ?: "—"),
                    tr("ov_poolHacd") to (poolHacd?.toString() ?: "—"),
                )
            } else {
                listOf(
                    tr("p.price") to (p?.let { formatPrice(it.poolPrice) } ?: "—"),
                    tr("proto_circ") to "—",
                    tr("p.poolHac") to (p?.let { formatHac(it.poolHac) } ?: "—"),
                    tr("p.poolDs") to (p?.poolDs ?: "—"),
                    tr("p.lpTotal") to (p?.lpTotal ?: "—"),
                    tr("ov_poolHacd") to (poolHacd?.toString() ?: "—"),
                )
            }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                cells.chunked(3).forEach { row ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        row.forEach { (k, v) ->
                            Card(
                                Modifier.weight(1f),
                                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                shape = RoundedCornerShape(10.dp),
                            ) {
                                Column(Modifier.padding(10.dp)) {
                                    Text(k, style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                                    Spacer(Modifier.height(4.dp))
                                    Text(
                                        v,
                                        style = MaterialTheme.typography.bodyMedium.copy(
                                            fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold),
                                        maxLines = 1,
                                        color = when {
                                            k == "HAC" -> Blue
                                            k == tr("ov_due") -> Gold
                                            k == tr("ov_onchain") -> Green
                                            else -> MaterialTheme.colorScheme.onSurface
                                        },
                                    )
                                }
                            }
                        }
                        if (row.size < 3) repeat(3 - row.size) { Box(Modifier.weight(1f)) }
                    }
                }
            }
        }
        item {
            Section(tr("home_quick")) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    QuickBtn(tr("tab_swap"), { onGo("trade") }, Modifier.weight(1f))
                    QuickBtn(tr("tab_hacd_short"), { onGo("hacd") }, Modifier.weight(1f))
                    QuickBtn(tr("tab_xfer"), { onGo("xfer") }, Modifier.weight(1f))
                    QuickBtn(tr("tab_loan"), { onGo("loan") }, Modifier.weight(1f))
                }
            }
        }
        item {
            Section(tr("tx_recent")) {
                if (txs.isEmpty()) {
                    Text(tr("tx_empty"), style = MaterialTheme.typography.bodySmall)
                } else {
                    txs.take(5).forEach { r ->
                        TxRowMini(r)
                    }
                    OutlinedButton(onClick = { onGo("history") }, modifier = Modifier.fillMaxWidth()) {
                        Text(tr("home_allHistory"))
                    }
                }
            }
        }
    }
}

@Composable
private fun QuickBtn(label: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    OutlinedButton(onClick = onClick, modifier = modifier) {
        Text(label, maxLines = 1, style = MaterialTheme.typography.labelMedium)
    }
}


/** 概览页的最近活动单行（点开可看全部）。 */
@Composable
private fun TxRowMini(r: org.json.JSONObject) {
    val kind = r.optString("kind", "")
    val (label, cls) = txKindLabel(kind)
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier.background(
                when (cls) { "in" -> Color(0xFF3DD68C); "out" -> Color(0xFFF5A524); else -> Blue }.copy(alpha = 0.15f),
                RoundedCornerShape(8.dp),
            ).padding(horizontal = 6.dp, vertical = 3.dp),
        ) {
            Text(label, style = MaterialTheme.typography.labelSmall,
                color = when (cls) { "in" -> Color(0xFF3DD68C); "out" -> Color(0xFFF5A524); else -> Blue })
        }
        Spacer(Modifier.height(0.dp))
        Text(
            txAmountText(r),
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            modifier = Modifier.weight(1f).padding(start = 8.dp),
            maxLines = 1,
        )
        Text(txTimeText(r), style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
