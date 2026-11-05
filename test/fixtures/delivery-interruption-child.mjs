import { insertLocalCreativeImageBatch } from '../../mcp/lib/image-batch.mjs';
import { saveCowartCanvasSnapshot } from '../../mcp/lib/canvas-storage.mjs';
const projectDir=process.argv[2],args={projectDir,images:[{imagePath:projectDir+'/source.png'}],operationId:'interrupted-commit'};
const result=await insertLocalCreativeImageBatch(args,process.argv[3]==='interrupt'?{
  saveCanvasSnapshot:async(input,snapshot)=>{
    await saveCowartCanvasSnapshot(input,snapshot);
    process.send({committed:true,shapeIds:Object.values(snapshot.store).filter(s=>s.typeName==='shape').map(s=>s.id)});
    await new Promise(()=>{});
  }
}:{});
process.send({result});
