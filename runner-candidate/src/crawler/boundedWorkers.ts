/** 固定并发处理一组任务：先完成的工人直接取下一项，不等同组最慢的那个。
 * 任一项失败后不再取新任务，等在途任务全部结束再抛出首个错误。 */
export async function mapWithWorkers<T,R>(items:readonly T[],limit:number,work:(item:T,index:number)=>Promise<R>):Promise<R[]>{
  const results=new Array<R>(items.length),errors:unknown[]=[];let next=0;
  const worker=async()=>{
    while(next<items.length&&!errors.length){
      const index=next++;
      try{results[index]=await work(items[index]!,index);}catch(error){errors.push(error);}
    }
  };
  await Promise.all(Array.from({length:Math.min(limit,items.length)},worker));
  if(errors.length)throw errors[0];
  return results;
}
