package com.hacds.defi.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.hacds.defi.AppViewModel
import com.hacds.defi.ui.components.AddressLine
import com.hacds.defi.ui.components.AssetRow
import com.hacds.defi.ui.components.Notice
import com.hacds.defi.ui.components.Section
import com.hacds.defi.ui.tr

/**
 * 资产页（2026-12-19：对齐 PC 钱包「资产」）。
 *
 * ① 资产卡（资产总览：HAC/HACE 系列/HACD/预期 hacds/到期/链上 hacds/HAC 积分/SAT/其它资产）
 * ② 我的地址表（本地钱包列表，地址可一键复制）
 * ③ HACD 摘要（颗数 + 预期 hacds）
 */
@Composable
fun AssetsScreen(vm: AppViewModel) {
    val assets by vm.assets.collectAsState()
    val session by vm.session.collectAsState()
    val wallets by vm.wallets.collectAsState()
    val addr = session.address

    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // ① 资产卡
        item {
            Section(tr("ov_assets")) {
                val a = assets
                if (addr == null) {
                    Notice(tr("acct_locked"))
                } else {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = { vm.refreshAssets() }, modifier = Modifier.weight(1f)) {
                            Text(tr("acct_refresh"))
                        }
                        OutlinedButton(onClick = { vm.refreshProtocolPublic() }, modifier = Modifier.weight(1f)) {
                            Text(tr("ov_protocol"))
                        }
                    }
                    if (a == null) {
                        Text(tr("ov_loading"), style = MaterialTheme.typography.bodySmall)
                    } else {
                        AssetRow("HAC", tr("ov_hac"), formatHac(a.hac))
                        AssetRow("HACD", tr("ov_hacd"), tr("x_nDiamonds", a.diamondCount))
                        AssetRow("HACDS", tr("ov_expect"),
                            a.expectedHacds?.toString() ?: tr("ov_loadHacdCalc"))
                        AssetRow("HACDS", tr("ov_due"), a.due ?: "—")
                        AssetRow("HACDS", tr("ov_onchain"), a.hacdsOnchain)
                        AssetRow("HAC", tr("ov_hacPoints"), a.hacPoints ?: "—")
                        AssetRow("SAT", tr("ov_sat"), a.satoshi.toString())
                        if (a.otherAssets.isNotEmpty()) {
                            Text(tr("ov_others"), style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                            a.otherAssets.forEach { o ->
                                val serial = o.optString("serial")
                                AssetRow(serial, "#$serial", o.optString("amount", "0"))
                            }
                        }
                        if (a.expectedHacds == null && a.diamonds.isNotEmpty()) {
                            Button(onClick = { vm.loadHacdDetails() }, modifier = Modifier.fillMaxWidth()) {
                                Text(tr("ov_loadHacd"))
                            }
                        }
                    }
                }
            }
        }
        // ② 我的地址（本地钱包地址，可复制）
        item {
            Section(tr("assets_addrs"), subtitle = tr("assets_addrsNote")) {
                if (wallets.isEmpty()) {
                    Text(tr("assets_noAddrs"), style = MaterialTheme.typography.bodySmall)
                } else {
                    wallets.forEach { w ->
                        val cur = (w.address == addr)
                        Column(Modifier.fillMaxWidth().padding(vertical = 3.dp)) {
                            AddressLine(w.address + if (cur) "  ●" else "", bold = cur)
                            if (w.label.isNotBlank()) {
                                Text(w.label, style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
            }
        }
        // ③ HACD 摘要
        item {
            Section(tr("tab_hacd")) {
                val a = assets
                Text("${tr("ov_hacd")} ${a?.diamondCount ?: "—"}",
                    style = MaterialTheme.typography.bodySmall)
                Text("${tr("ov_expect")} ${a?.expectedHacds?.toString() ?: "—"}",
                    style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.height(4.dp))
                OutlinedButton(onClick = { vm.refreshAssets() }, modifier = Modifier.fillMaxWidth()) {
                    Text(tr("acct_refresh"))
                }
            }
        }
    }
}
