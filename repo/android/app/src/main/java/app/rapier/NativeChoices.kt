package app.rapier

import android.content.Context
import android.graphics.Typeface
import android.view.Gravity
import android.widget.LinearLayout
import android.widget.TextView

internal class NativeChoices(private val context: Context) {
    fun dp(value: Int): Int = (value * context.resources.displayMetrics.density).toInt()
    val ink: Int get() = context.getColor(R.color.widget_ink)
    val page: Int get() = context.getColor(R.color.widget_page)
    val mono: Typeface get() = context.resources.getFont(R.font.geist_mono)
    fun stack() = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(12), dp(12), dp(12), dp(12))
        setBackgroundColor(page)
    }
    fun words(text: String) = TextView(context).apply {
        this.text = text
        typeface = mono; textSize = 14f; setTextColor(ink)
        setPadding(dp(12), dp(12), dp(12), dp(12))
    }
    fun choice(text: String, action: () -> Unit) = words(text.uppercase()).apply {
        minHeight = dp(56); gravity = Gravity.CENTER_VERTICAL
        setBackgroundColor(context.getColor(R.color.widget_row))
        isClickable = true; isFocusable = true
        layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(6) }
        setOnClickListener { action() }
        accessibilityDelegate = object : android.view.View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: android.view.View, info: android.view.accessibility.AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info); info.className = "android.widget.Button"
            }
        }
    }
}
