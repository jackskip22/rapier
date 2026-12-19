package app.rapier

import org.junit.runner.Description
import org.junit.runner.Runner
import org.junit.runner.notification.RunNotifier
import org.robolectric.RobolectricTestRunner

class Java21Robolectric(type: Class<*>) : Runner() {
    private val java21 = (System.getProperty("java.specification.version") ?: "0").substringBefore('.').toIntOrNull()?.let { it >= 21 } == true
    private val inner: Runner? = if (java21) RobolectricTestRunner(type) else null
    private val skipped = Description.createSuiteDescription(type)
    override fun getDescription(): Description = inner?.description ?: skipped
    override fun run(notifier: RunNotifier) { if (inner != null) inner.run(notifier) else notifier.fireTestIgnored(skipped) }
}
