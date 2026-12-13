package com.aquascan.mobile;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.aquascan.mobile.vision.AquaVisionPlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(AquaVisionPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
