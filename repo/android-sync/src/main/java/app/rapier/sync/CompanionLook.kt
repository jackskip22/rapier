package app.rapier.sync

import android.app.Activity
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowInsetsController
import android.widget.LinearLayout
import android.widget.TextView

internal class CompanionLook(private val activity: Activity) {
    private val dark = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    val ground = if (dark) Color.BLACK else Color.WHITE
    val ink = if (dark) Color.WHITE else Color.BLACK
    private val row = if (dark) 0xFF1A1A1A.toInt() else 0xFFE7E7E7.toInt()
    private val pressed = if (dark) 0xFF333333.toInt() else 0xFFD2D2D2.toInt()

    fun dp(value: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), activity.resources.displayMetrics).toInt()

    fun window() {
        activity.window.decorView.setBackgroundColor(ground)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) activity.window.insetsController?.setSystemBarsAppearance(
            if (dark) 0 else WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)
    }

    fun <T : TextView> text(view: T, size: Float, head: Boolean = false): T = view.apply {
        setTextColor(ink); setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        if (head) { text = text.toString().lowercase(); setTypeface(Typeface.SANS_SERIF, Typeface.BOLD) }
        setPadding(0, dp(8), 0, dp(8))
    }

    fun <T : TextView> choice(view: T, inverted: Boolean = false): T = view.apply {
        val fill = if (inverted) ink else row
        background = RippleDrawable(ColorStateList.valueOf(if (inverted) 0xFF666666.toInt() else pressed), ColorDrawable(fill), null)
        stateListAnimator = null; elevation = 0f
        setTextColor(if (inverted) ground else ink)
        typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD); isAllCaps = true; letterSpacing = 0.06f
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        gravity = Gravity.CENTER_VERTICAL or Gravity.START
        minHeight = dp(56); minimumHeight = dp(56); setPadding(dp(14), 0, dp(14), 0)
        isClickable = true; isFocusable = true
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(6) }
    }

    fun <T : TextView> field(view: T): T = view.apply {
        background = ColorDrawable(row); setTextColor(ink); setHintTextColor(ink and 0x99FFFFFF.toInt())
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f); minHeight = dp(56); setPadding(dp(14), 0, dp(14), 0)
    }
}
