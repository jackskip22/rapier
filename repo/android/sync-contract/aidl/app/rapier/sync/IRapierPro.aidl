package app.rapier.sync;
import android.os.Bundle;

// Rapier owns Pro. The companion receives this callback only over the signed sync connection,
// then asks again before each plain-file operation. No purchase token or entitlement cache crosses.
interface IRapierPro {
    Bundle hasProEntitlement(int major) = 0;
}
