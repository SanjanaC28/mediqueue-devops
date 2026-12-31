pipeline {
    agent any

    environment {
        DOCKER_USER = "sanjanaa28"
        BACKEND_IMG = "${DOCKER_USER}/mediqueue-backend"
        FRONTEND_IMG = "${DOCKER_USER}/mediqueue-frontend"
        KUBECONFIG = "C:\\Users\\sanju\\.kube\\config"
    }

    stages {
        stage('1. Checkout Code') {
            steps {
                git branch: 'main', url: 'https://github.com/SanjanaC28/mediqueue-devops.git'
            }
        }

        stage('2. Run API Tests (Newman)') {
            steps {
                bat '''
                    cd backend
                    call npm install
                    start "MediQueueBackend" /B node server.js
                    ping 127.0.0.1 -n 6 > nul
                    cd ..
                    call npx --yes newman run postman/mediqueue_collection.json
                    set TEST_STATUS=%ERRORLEVEL%
                    taskkill /F /IM node.exe /T 2>nul
                    exit /b %TEST_STATUS%
                '''
            }
        }

        stage('3. Build Docker Images') {
            steps {
                bat """
                    docker build -t ${BACKEND_IMG}:latest ./backend
                    docker build -t ${FRONTEND_IMG}:latest ./frontend
                """
            }
        }

        stage('4. Push to Docker Hub') {
            steps {
                withCredentials([usernamePassword(credentialsId: 'dockerhub-creds', usernameVariable: 'USER', passwordVariable: 'PASS')]) {
                    bat """
                        docker login -u %USER% -p %PASS%
                        docker push ${BACKEND_IMG}:latest
                        docker push ${FRONTEND_IMG}:latest
                    """
                }
            }
        }

        stage('5. Deploy to Kubernetes') {
            steps {
                bat '''
                    kubectl apply -f k8s/mongo-deployment.yaml
                    kubectl apply -f k8s/backend-deployment.yaml
                    kubectl apply -f k8s/frontend-deployment.yaml
                    kubectl rollout restart deployment/mediqueue-backend
                    kubectl rollout restart deployment/mediqueue-frontend
                    kubectl get pods
                '''
            }
        }
    }
}