package com.hacds.defi.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.NavigationDrawerItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.hacds.defi.AppViewModel
import com.hacds.defi.ui.components.AddressLine
import com.hacds.defi.ui.screens.AssetsScreen
import com.hacds.defi.ui.screens.HacdScreen
import com.hacds.defi.ui.screens.LiquidationScreen
import com.hacds.defi.ui.screens.OfflineScreen
import com.hacds.defi.ui.screens.OpTabScreen
import com.hacds.defi.ui.screens.OverviewScreen
import com.hacds.defi.ui.screens.ProtocolScreen
import com.hacds.defi.ui.screens.QueryScreen
import com.hacds.defi.ui.screens.SettingsScreen
import com.hacds.defi.ui.screens.TxHistoryScreen
import com.hacds.defi.ui.screens.WalletScreen
import com.hacds.defi.ui.theme.HacdsTheme
import kotlinx.coroutines.launch

/**
 * 一级导航（2026-12-19 重构：以 PC 端 UI 为基准）。
 *
 * 与 PC 左侧栏完全一致的三组 + 11 个入口：
 *   钱包：概览 / 资产 / 协议 / 转账 / 交易记录
 *   DeFi：交易 / HACD / 借贷 / 资金
 *   系统：工具 / 设置
 *
 * 移动端用「侧滑抽屉导航 + 顶部标题栏」承载（窄屏无法容纳常驻左栏）：
 *   · 顶栏 ☰ 打开抽屉，或从左缘右滑
 *   · 顶栏右侧：刷新 / 锁定 / 设置（对应 PC 顶栏的 刷新资产 / 锁定 / 设置）
 *   · 顶栏下方一行：当前地址 + 一键复制（对应 PC 顶栏地址区）
 */
enum class MainTab(val key: String, val group: String, val titleKey: String, val ico: String) {
    Home("home", "wallet", "tab_home", "◈"),
    Assets("assets", "wallet", "tab_assets", "▤"),
    Proto("proto", "wallet", "tab_proto", "◉"),
    Xfer("xfer", "wallet", "tab_xfer", "→"),
    History("history", "wallet", "tab_history", "☰"),
    Trade("trade", "defi", "tab_trade2", "⇄"),
    Hacd("hacd", "defi", "tab_hacd2", "◆"),
    Loan("loan", "defi", "tab_loan", "¥"),
    Fund("fund", "defi", "tab_fund", "▧"),
    Tools("tools", "system", "tab_tools", "⋯"),
    Settings("settings", "system", "tab_settings", "⚙"),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppRoot() {
    HacdsTheme {
        val vm: AppViewModel = viewModel()
        val ctx = LocalContext.current
        val session by vm.session.collectAsState()

        // 测试/深度链接：intent extra "tab"(0..n) 直达指定页
        val act = ctx as? android.app.Activity
        val startTab = act?.intent?.getIntExtra("tab", 0) ?: 0
        var tabIdx by remember {
            mutableIntStateOf(startTab.coerceIn(0, MainTab.entries.size - 1))
        }

        // 首次进入加载钱包列表 + 公开协议状态 + 清算台账
        remember { vm.refreshWallets(); vm.refreshProtocolPublic(); vm.refreshLiquidation(); true }

        // 解锁后拉资产与金库
        LaunchedEffect(session.address) {
            if (session.address != null) {
                vm.refreshAssets()
                vm.refreshProtocol()
                vm.refreshVault(force = true)
                if (MainTab.entries[tabIdx] == MainTab.Home || MainTab.entries[tabIdx] == MainTab.History) {
                    vm.loadTxHistory("all", true)
                }
            }
        }

        val drawerState = rememberDrawerState(DrawerValue.Closed)
        val scope = rememberCoroutineScope()
        val curTab = MainTab.entries[tabIdx]

        ModalNavigationDrawer(
            drawerState = drawerState,
            drawerContent = {
                ModalDrawerSheet {
                    Column(Modifier.padding(horizontal = 8.dp).verticalScroll(rememberScrollState())) {
                        Row(
                            Modifier.fillMaxWidth().padding(16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("HacdsDeFi", style = MaterialTheme.typography.titleMedium,
                                fontFamily = FontFamily.Monospace)
                        }
                        listOf("wallet" to "nav_wallet", "defi" to "nav_defi", "system" to "nav_system")
                            .forEach { (group, labelKey) ->
                                Text(
                                    tr(labelKey),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                                )
                                MainTab.entries.filter { it.group == group }.forEach { t ->
                                    NavigationDrawerItem(
                                        label = { Text(t.ico + "  " + tr(t.titleKey), maxLines = 1) },
                                        selected = t == curTab,
                                        onClick = {
                                            tabIdx = t.ordinal
                                            scope.launch { drawerState.close() }
                                        },
                                        modifier = Modifier.padding(NavigationDrawerItemDefaults.ItemPadding),
                                    )
                                }
                            }
                        Spacer(Modifier.height(24.dp))
                    }
                }
            },
        ) {
            Scaffold(
                topBar = {
                    TopAppBar(
                        title = {
                            Text(tr(curTab.titleKey), style = MaterialTheme.typography.titleMedium)
                        },
                        navigationIcon = {
                            IconButton(onClick = { scope.launch { drawerState.open() } }) {
                                Icon(Icons.Filled.Menu, contentDescription = tr("tab_more"))
                            }
                        },
                        actions = {
                            IconButton(onClick = {
                                when (curTab) {
                                    MainTab.Home, MainTab.Assets -> { vm.refreshAssets(); vm.refreshProtocolPublic() }
                                    MainTab.Proto -> vm.refreshProtocolPublic()
                                    MainTab.History -> vm.loadTxHistory("all", session.address != null)
                                    MainTab.Trade -> vm.refreshProtocolPublic()
                                    MainTab.Hacd -> vm.refreshAssets()
                                    MainTab.Loan, MainTab.Fund -> { vm.refreshAssets(); vm.refreshProtocol() }
                                    else -> vm.refreshProtocolPublic()
                                }
                            }) {
                                Icon(Icons.Filled.Refresh, contentDescription = tr("acct_refresh"))
                            }
                            if (session.unlocked) {
                                IconButton(onClick = { vm.lock() }) {
                                    Icon(Icons.Filled.Lock, contentDescription = tr("acct_lockOut"))
                                }
                            }
                            IconButton(onClick = { tabIdx = MainTab.Settings.ordinal }) {
                                Icon(Icons.Filled.Settings, contentDescription = tr("tab_settings"))
                            }
                        },
                    )
                },
            ) { pad ->
                Column(Modifier.padding(pad).fillMaxSize()) {
                    // 顶栏下方地址条：一键复制（对应 PC 顶栏地址区）
                    AddressBar(session.address)
                    when (curTab) {
                        MainTab.Home -> OverviewScreen(vm) { key ->
                            MainTab.entries.firstOrNull { it.key == key }?.let { tabIdx = it.ordinal }
                        }
                        MainTab.Assets -> AssetsScreen(vm)
                        MainTab.Proto -> ProtocolScreen(vm)
                        MainTab.Xfer -> OpTabScreen(vm, "xfer")
                        MainTab.History -> TxHistoryScreen(vm, publicScope = session.address == null)
                        MainTab.Trade -> TradeScreen(vm)
                        MainTab.Hacd -> HacdScreen(vm)
                        MainTab.Loan -> OpTabScreen(vm, "loan")
                        MainTab.Fund -> OpTabScreen(vm, "fund")
                        MainTab.Tools -> ToolsTab(vm)
                        MainTab.Settings -> SettingsScreen(vm)
                    }
                }
            }
        }

        // 首次进入：若当前在交易记录页，拉一次流水
        LaunchedEffect(Unit) {
            if (MainTab.entries[tabIdx] == MainTab.History) {
                vm.loadTxHistory("all", session.address != null)
            }
        }
    }
}

/** 顶栏下方的地址条：解锁显示完整地址 + 复制按钮；未解锁显示提示。 */
@Composable
private fun AddressBar(address: String?) {
    if (address == null) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(tr("acct_locked"), style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        return
    }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AddressLine(address, maxLines = 1, bold = true, modifier = Modifier.weight(1f))
    }
}

/**
 * 交易页：PC 的「交易」页（兑换 + 流动性两个分段）在移动端用 FilterChip 分段切换。
 */
@Composable
private fun TradeScreen(vm: AppViewModel) {
    var seg by remember { mutableStateOf("swap") }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            FilterChip(selected = seg == "swap", onClick = { seg = "swap" },
                label = { Text(tr("tab_swap"), style = MaterialTheme.typography.labelSmall) })
            FilterChip(selected = seg == "lp", onClick = { seg = "lp" },
                label = { Text(tr("tab_lp"), style = MaterialTheme.typography.labelSmall) })
        }
        if (seg == "swap") OpTabScreen(vm, "swap") else OpTabScreen(vm, "lp")
    }
}

/** 工具页：只读查询 + 清算台账 + 离线签名 + OTC + 钱包管理。 */
@Composable
private fun ToolsTab(vm: AppViewModel) {
    val titles = listOf(
        tr("tab_query"), tr("tab_liq"), tr("tab_offline"), tr("otc_title"), tr("tab_wallet"),
    )
    var idx by remember { mutableIntStateOf(0) }
    val session by vm.session.collectAsState()
    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())
                .padding(horizontal = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            titles.forEachIndexed { i, title ->
                FilterChip(
                    selected = idx == i,
                    onClick = { idx = i },
                    label = { Text(title, style = MaterialTheme.typography.labelSmall, maxLines = 1) },
                )
            }
        }
        when (idx) {
            0 -> QueryScreen(vm)
            1 -> LiquidationScreen(vm)
            2 -> OfflineScreen(vm)
            3 -> com.hacds.defi.ui.screens.OtcScreen(vm, unlocked = session.unlocked)
            else -> WalletScreen(vm)
        }
    }
}
