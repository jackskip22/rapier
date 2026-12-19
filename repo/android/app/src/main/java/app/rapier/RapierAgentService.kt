package app.rapier

import android.app.appfunctions.AppFunctionException
import android.app.appfunctions.AppFunctionService
import android.app.appfunctions.ExecuteAppFunctionRequest
import android.app.appfunctions.ExecuteAppFunctionResponse
import android.app.appsearch.GenericDocument
import android.content.pm.SigningInfo
import android.os.CancellationSignal
import android.os.OutcomeReceiver
import androidx.annotation.RequiresApi
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import org.json.JSONObject

@RequiresApi(36)
class RapierAgentService : AppFunctionService() {
    private val work: ExecutorService = Executors.newFixedThreadPool(2)

    override fun onExecuteFunction(
        request: ExecuteAppFunctionRequest,
        callingPackage: String,
        signingInfo: SigningInfo,
        cancellationSignal: CancellationSignal,
        callback: OutcomeReceiver<ExecuteAppFunctionResponse, AppFunctionException>,
    ) {
        work.execute { answer(request.functionIdentifier, request.parameters, shapes, callback) }
    }

    private val shapes: JSONObject by lazy { JSONObject(assets.open(SHAPES).bufferedReader().use { it.readText() }) }

    override fun onDestroy() {
        work.shutdown()
        super.onDestroy()
    }

    internal companion object {
        const val SHAPES = "app_functions_tools.json"

        fun answer(functionId: String, parameters: GenericDocument, shapes: JSONObject,
            callback: OutcomeReceiver<ExecuteAppFunctionResponse, AppFunctionException>) {
            val tools = shapes.keys().asSequence().toSet()
            val arguments = AgentFunctions.toolOf(functionId, tools)?.let { AppFunctionArguments.json(parameters, shapes.getJSONObject(it)).toString() }
                ?: parameters.getPropertyString("arguments")
            when (val outcome = AgentFunctions.outcome(functionId, parameters.getPropertyString("name"), arguments, tools)) {
                is AgentFunctions.Outcome.Reply -> callback.onResult(ExecuteAppFunctionResponse(GenericDocument.Builder<GenericDocument.Builder<*>>("", "", "")
                    .setPropertyString(ExecuteAppFunctionResponse.PROPERTY_RETURN_VALUE, outcome.json).build()))
                is AgentFunctions.Outcome.Refusal -> callback.onError(AppFunctionException(outcome.code, outcome.message))
            }
        }
    }
}
