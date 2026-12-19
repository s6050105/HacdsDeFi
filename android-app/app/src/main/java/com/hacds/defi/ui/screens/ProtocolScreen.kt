package com.hacds.defi.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.hacds.defi.AppViewModel
import com.hacds.defi.ui.components.KV
import com.hacds.defi.ui.components.Section
import com.hacds.defi.ui.tr

/**
 * 协议页（2026-12-19：对齐 PC 钱包「协议」）。
 *
 * 四组分区的公开链上数据（不依赖解锁）：
 *   ① 流通与通缩（hacds 总量相关，节点能拿到的）
 *   ② AMM 池子（池 HAC / 池 hacds / 池价 / LP 总量）
 *   ③ 费用与金库（金库待结算）
 *   ④ 借贷总览（债务 / 抵押 / 健康度 / 可借）
 */
@Composable
fun ProtocolScreen(vm: AppViewModel) {
    val p by vm.protocol.collectAsState()
    val session by vm.session.collectAsState()
    val poolHacd by vm.poolHacdCount.collectAsState()

    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        item {
            Button(onClick = { vm.refreshProtocolPublic() }, modifier = Modifier.fillMaxWidth()) {
                Text(tr("acct_refresh"))
            }
        }
        if (p == null) {
            item { Text(tr("ov_loading"), style = MaterialTheme.typography.bodySmall) }
            return@LazyColumn
        }
        val pr = p!!
        item {
            Section(tr("proto_gFlow")) {
                KV(tr("proto_circ"), "—")
                KV(tr("ov_poolHacd"), poolHacd?.toString() ?: "—")
                KV(tr("proto_totalSupply"), "—")
            }
        }
        item {
            Section(tr("proto_gAmm")) {
                KV(tr("p_poolHac"), formatHac(pr.poolHac), mono = true)
                KV(tr("p_poolDs"), pr.poolDs ?: "—", mono = true)
                KV(tr("p_price"), formatPrice(pr.poolPrice), mono = true)
                KV(tr("p_lpTotal"), pr.lpTotal ?: "—", mono = true)
            }
        }
        item {
            Section(tr("proto_gFee")) {
                KV(tr("p_stakedHac"), formatHac(pr.stakedHac), mono = true)
                KV(tr("p_stakedDs"), pr.stakedDs ?: "—", mono = true)
                KV(tr("p_treHac"), formatHac(pr.treHac), mono = true)
                KV(tr("p_treDs"), pr.treDs ?: "—", mono = true)
            }
        }
        item {
            Section(tr("proto_gLoan"), subtitle = if (session.address == null) tr("acct_locked") else null) {
                KV(tr("p_debt"), formatHac(pr.debt), mono = true)
                KV(tr("p_coll"), pr.coll ?: "—", mono = true)
                val h = pr.health?.toIntOrNull()
                KV(tr("p_health"), if (h != null && h > 0) (if (h == 999) "—" else "$h%") else "—", mono = true)
            }
        }
    }
}
