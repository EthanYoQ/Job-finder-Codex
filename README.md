# 老分支归档（2026-12-15）

这里保存了整理仓库时删掉的 407 个分支。每个分支的名字和最后一次提交记在 `branches.tsv`，提交本身都挂在这个标签下，没有丢失。

恢复某个分支：

```
git fetch origin tag archive/old-branches-20261215
git push origin <提交号>:refs/heads/<分支名>
```
