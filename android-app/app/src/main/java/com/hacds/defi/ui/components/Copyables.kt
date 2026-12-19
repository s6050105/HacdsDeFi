package com.hacds.defi.ui.components

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.hacds.defi.ui.tr

/**
 * 复制到剪贴板 + Toast 提示（2026-12-19，PC 钱包「一键复制」的 Android 等价物）。
 *
 * 用系统 ClipboardManager + 原生 Toast —— 在任何 Composable 里单行调用，
 * 不依赖 snackbar host 的层级，也不会被滚动容器裁掉。
 */
fun copyText(ctx: Context, text: String, toast: String? = null) {
    if (text.isEmpty()) return
    try {
        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText("hacds", text))
        Toast.makeText(ctx, toast ?: tr("common_copied"), Toast.LENGTH_SHORT).show()
    } catch (_: Exception) {
        // 剪贴板不可用时静默失败，不打断界面
    }
}

/** 地址行：地址文本（可截断）+ 右侧一键复制按钮。 */
@Composable
fun AddressLine(
    address: String,
    modifier: Modifier = Modifier,
    maxLines: Int = 1,
    bold: Boolean = false,
) {
    val ctx = LocalContext.current
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(
            address.ifBlank { "—" },
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
            maxLines = maxLines,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (address.isNotBlank()) {
            IconButton(
                onClick = { copyText(ctx, address) },
                modifier = Modifier.size(28.dp),
            ) {
                Icon(
                    Icons.Filled.ContentCopy,
                    contentDescription = tr("addr_copy"),
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}

/** 小号「复制」文字按钮（用于卡片内的次级位置）。 */
@Composable
fun CopyPill(text: String, value: String, modifier: Modifier = Modifier) {
    val ctx = LocalContext.current
    androidx.compose.material3.OutlinedButton(
        onClick = { copyText(ctx, value) },
        modifier = modifier,
        shape = RoundedCornerShape(6.dp),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 8.dp, vertical = 0.dp),
    ) {
        Icon(
            Icons.Filled.ContentCopy,
            contentDescription = null,
            modifier = Modifier.size(13.dp),
        )
        Text(
            " " + text,
            style = MaterialTheme.typography.labelSmall,
            maxLines = 1,
        )
    }
}
