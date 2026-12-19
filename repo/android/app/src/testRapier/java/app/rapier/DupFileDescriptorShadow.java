package app.rapier;

import android.os.ParcelFileDescriptor;
import java.io.FileDescriptor;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.annotation.RealObject;
import org.robolectric.shadow.api.Shadow;
import org.robolectric.shadows.ShadowParcelFileDescriptor;
import org.robolectric.util.ReflectionHelpers;

@Implements(ParcelFileDescriptor.class)
public class DupFileDescriptorShadow extends ShadowParcelFileDescriptor {
    @RealObject private ParcelFileDescriptor real;
    private boolean sharesDescriptor;

    @Implementation
    protected int getFd() {
        if (!sharesDescriptor) return super.getFd();
        FileDescriptor descriptor = ReflectionHelpers.getField(real, "mFd");
        return (Integer) ReflectionHelpers.getField(descriptor, "fd");
    }

    @Implementation
    protected void close() throws java.io.IOException {
        if (!sharesDescriptor) super.close();
    }

    @Implementation
    protected static ParcelFileDescriptor dup(FileDescriptor original) {
        ParcelFileDescriptor shared = ReflectionHelpers.callConstructor(ParcelFileDescriptor.class,
                ReflectionHelpers.ClassParameter.from(FileDescriptor.class, original));
        ((DupFileDescriptorShadow) Shadow.extract(shared)).sharesDescriptor = true;
        return shared;
    }
}
